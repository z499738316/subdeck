import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-versions-test-'));
process.env.DATA_DIR = dataDir;

const {
  db,
  deleteResource,
  findResourceById,
  insertResource,
  updateResource,
} = await import('../src/db.js');
const { decryptSecret, encryptSecret } = await import('../src/crypto.js');
const {
  aiFlagsForPayload,
  buildVersionPayload,
  cleanupAllResourceVersions,
  cleanupResourceVersions,
  diffResourceVersions,
  listResourceVersions,
  recordResourceVersion,
  recordVersionSafe,
  redactUrlsInText,
  restoreResourceVersion,
  versionContentBytes,
  versionPayloadHash,
} = await import('../src/versions.js');
const {
  getSettingsForClient,
  readVersionRetention,
  updateSettings,
  validateVersionRetention,
} = await import('../src/settings.js');
const { syncDueResources } = await import('../src/resource-sync.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

let slugSeq = 0;
function nextSlug(prefix = 'ver') {
  slugSeq += 1;
  return `${prefix}-${Date.now().toString(36)}-${slugSeq}`;
}

function makeResource(kind = 'raw', overrides = {}) {
  const base = {
    slug: nextSlug(kind),
    name: `版本测试 ${kind}`,
    kind,
    ruleType: kind === 'rules' ? 'proxy' : '',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: 'alpha\nbeta\n',
    sourceUrl: '',
    sourceAutoUpdate: false,
    sourceInterval: 21600,
    accessToken: '',
    enabled: true,
    aiKeyCipher: '',
  };
  if (kind === 'ai_model') {
    base.content = '';
    base.ai = {
      protocol: 'openai',
      endpoints: [{ type: 'chat', path: '/v1/chat/completions', method: 'POST' }],
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o',
      auth: 'bearer',
      thinkingPolicy: 'auto',
      allowPrivate: true,
      pricing: {
        input: 1,
        output: 2,
        cacheWrite: 0,
        cacheRead: 0,
        request: 0.5,
        multiplier: 1.5,
        configured: true,
      },
    };
  }
  return insertResource({ ...base, ...overrides });
}

function makeResourceForAi(overrides = {}) {
  const resource = makeResource('ai_model', overrides);
  return { resource, ai: overrides.ai || resource.ai };
}

function versionRows(resourceId) {
  return db
    .prepare('SELECT * FROM resource_versions WHERE resource_id = ? ORDER BY version_no ASC')
    .all(Number(resourceId));
}

function assertHttpError(fn, status, code) {
  try {
    fn();
  } catch (err) {
    assert.equal(err.status, status, err.stack);
    assert.equal(err.extra?.code, code, err.stack);
    return err;
  }
  assert.fail(`预期抛出 ${status} ${code}`);
}

function storedPayload(row) {
  return JSON.parse(decryptSecret(row.payload_encrypted));
}

test('AC-D6-01/03 手动版本：创建、相同内容、元数据、当前标记与分页', () => {
  const resource = makeResource('raw', { content: 'alpha\nbeta\n' });
  const first = recordResourceVersion(resource, { source: 'manual', actor: '管理员' });
  assert.equal(first.created, true);
  assert.equal(first.version.versionNo, 1);
  assert.equal(first.version.source, 'manual');
  assert.equal(first.version.actor, '管理员');
  assert.equal(first.version.summary.mode, 'initial');
  assert.equal(first.version.contentBytes, Buffer.byteLength('alpha\nbeta\n'));
  assert.equal(first.version.payloadVersion, 1);
  assert.equal(first.version.isCurrent, true);
  assert.equal(first.version.aiFlags, null);

  // 重复保存相同 payload 不生成版本。
  const same = recordVersionSafe(resource, { source: 'manual', actor: '管理员' });
  assert.equal(same.created, false);
  assert.equal(same.skipped, 'unchanged');
  assert.equal(versionRows(resource.id).length, 1);

  // 仅元数据/访问密钥/来源链接变化不生成版本，且 payload 不包含这些字段。
  const metadata = updateResource(resource.id, {
    ...resource,
    name: '重命名',
    description: '描述变化',
    enabled: false,
    accessToken: 'access-token-secret',
    sourceUrl: 'https://example.com/feed.txt?token=TEST_SECRET_TOKEN',
    sourceAutoUpdate: true,
    interval: 43200,
  });
  const afterMeta = recordVersionSafe(metadata, {
    source: 'manual',
    actor: '管理员',
    previousResource: resource,
  });
  assert.equal(afterMeta.created, false);
  assert.equal(afterMeta.skipped, 'unchanged');
  assert.equal(versionRows(resource.id).length, 1);

  const payload = storedPayload(versionRows(resource.id)[0]);
  assert.deepEqual(payload, { v: 1, kind: 'raw', content: 'alpha\nbeta\n' });
  const payloadText = JSON.stringify(payload);
  for (const secret of ['access-token-secret', 'TEST_SECRET_TOKEN', '重命名', '描述变化']) {
    assert.equal(payloadText.includes(secret), false, `payload 不应包含 ${secret}`);
  }
  assert.equal(payloadText.includes('sourceUrl'), false);
  assert.equal(payloadText.includes('accessToken'), false);
  assert.equal(payloadText.includes('enabled'), false);

  // A -> B -> A：生成 v3，当前标记取最大 versionNo 的同哈希版本。
  const second = updateResource(resource.id, {
    ...metadata,
    content: 'alpha\nGamma\n',
  });
  const v2 = recordVersionSafe(second, {
    source: 'manual',
    actor: '管理员',
    previousResource: metadata,
  });
  assert.equal(v2.created, true);
  assert.equal(v2.version.versionNo, 2);
  assert.equal(v2.version.summary.mode, 'lines');
  assert.equal(v2.version.summary.addedLines, 1);
  assert.equal(v2.version.summary.removedLines, 1);

  const third = updateResource(resource.id, { ...second, content: 'alpha\nbeta\n' });
  const v3 = recordVersionSafe(third, {
    source: 'manual',
    actor: '管理员',
    previousResource: second,
  });
  assert.equal(v3.created, true);
  assert.equal(v3.version.versionNo, 3);

  const list = listResourceVersions(resource.id);
  assert.equal(list.total, 3);
  assert.equal(list.page, 1);
  assert.equal(list.pageSize, 20);
  assert.equal(list.hasMore, false);
  assert.equal(list.currentVersionNo, 3);
  assert.equal(list.currentVersionId, v3.version.id);
  assert.deepEqual(list.items.map((item) => item.versionNo), [3, 2, 1]);
  assert.deepEqual(list.items.map((item) => item.isCurrent), [true, false, false]);
  assert.equal(list.items[0].contentHash, v3.version.contentHash);
  assert.equal(list.items[2].contentHash, v3.version.contentHash);
  assert.ok(list.note.includes('名称、启停、访问密钥、来源链接'));

  const requiredKeys = [
    'versionNo',
    'createdAt',
    'actor',
    'source',
    'contentBytes',
    'contentHash',
    'summary',
    'restoredFromVersionNo',
    'payloadVersion',
    'isCurrent',
    'aiFlags',
  ];
  for (const key of requiredKeys) assert.ok(key in list.items[0], `缺少字段 ${key}`);
  const listText = JSON.stringify(list);
  assert.equal(listText.includes('payloadEncrypted'), false);
  assert.equal(listText.includes('payload_encrypted'), false);
  assert.equal(listText.includes('"content"'), false);
  assert.equal(listText.includes('alpha'), false);

  // A -> B -> A 后 v1 与 v3 哈希相同：diff 应返回 identical，而不是伪造差异。
  const identical = diffResourceVersions(resource.id, first.version.id, v3.version.id);
  assert.equal(identical.identical, true);
  assert.deepEqual(identical.fields, []);
  assert.deepEqual(identical.lines, []);
  assert.deepEqual(identical.counts, { addedLines: 0, removedLines: 0, changedFields: 0 });
  assert.deepEqual(identical.redaction, { applied: false, sensitiveKeys: [] });

  const page2 = listResourceVersions(resource.id, { page: 2, pageSize: 2 });
  assert.deepEqual(page2.items.map((item) => item.versionNo), [1]);
  assert.equal(page2.total, 3);
  assert.equal(page2.hasMore, false);
  assert.equal(page2.currentVersionNo, 3);
  assert.equal(page2.items.some((item) => item.isCurrent), false);
  const page1 = listResourceVersions(resource.id, { page: 1, pageSize: 2 });
  assert.equal(page1.hasMore, true);
  assert.equal(page1.currentVersionNo, page2.currentVersionNo);

  assertHttpError(() => listResourceVersions(resource.id, { page: 0 }), 400, 'invalid_parameter');
  assertHttpError(
    () => listResourceVersions(resource.id, { pageSize: 201 }),
    400,
    'invalid_parameter'
  );
  assertHttpError(() => listResourceVersions(999999), 404, 'resource_not_found');

  // 模拟清理掉所有与当前哈希匹配的版本：当前标记为空，且不返回已删除 ID。
  const currentHash = list.currentVersionNo === null ? '' : list.items[0].contentHash;
  db.prepare('DELETE FROM resource_versions WHERE resource_id = ? AND content_hash = ?').run(
    resource.id,
    currentHash
  );
  const cleared = listResourceVersions(resource.id);
  assert.equal(cleared.currentVersionId, null);
  assert.equal(cleared.currentVersionNo, null);
  assert.equal(cleared.items.some((item) => item.isCurrent), false);
  assert.equal(cleared.items.some((item) => item.versionNo === 3), false);
});

test('AC-D6-01/04 代理规则仅改 behavior/format 生成精确字段摘要与 diff', () => {
  const resource = makeResource('rules', {
    content: 'DOMAIN,old.example\n',
    behavior: 'classical',
    format: 'text',
  });
  const v1 = recordResourceVersion(resource, { source: 'manual', actor: '管理员' });

  const changed = updateResource(resource.id, {
    ...resource,
    behavior: 'ipcidr',
    format: 'yaml',
  });
  const v2 = recordResourceVersion(changed, {
    source: 'manual',
    actor: '管理员',
    previousResource: resource,
  });

  assert.deepEqual(v2.version.summary.changedFields, ['behavior', 'format']);
  assert.equal(v2.version.summary.mode, 'fields');
  assert.equal(v2.version.summary.bytesDelta, 0);
  assert.equal(v2.version.contentBytes, v1.version.contentBytes);

  const diff = diffResourceVersions(resource.id, v1.version.id, v2.version.id);
  assert.equal(diff.identical, false);
  assert.deepEqual(diff.fields.map((field) => field.key), ['behavior', 'format']);
  assert.deepEqual(diff.fields.map((field) => field.label), ['规则行为', '输出格式']);
  assert.equal(diff.counts.changedFields, 2);
  assert.deepEqual(diff.lines, []);
  assert.equal(diff.redaction.applied, false);
  assert.equal(diff.from.versionNo, 1);
  assert.equal(diff.to.versionNo, 2);

  // 再改内容：字段 + 行级同时返回，旧→新方向。
  const thirdResource = updateResource(resource.id, {
    ...changed,
    content: 'DOMAIN,new.example\n',
  });
  const v3 = recordResourceVersion(thirdResource, {
    source: 'manual',
    actor: '管理员',
    previousResource: changed,
  });
  const diff2 = diffResourceVersions(resource.id, v1.version.id, v3.version.id);
  assert.deepEqual(diff2.fields.map((field) => field.key), ['behavior', 'format']);
  assert.ok(diff2.lines.some((line) => line.type === 'del' && line.text.includes('old.example')));
  assert.ok(diff2.lines.some((line) => line.type === 'add' && line.text.includes('new.example')));
  assert.ok(diff2.counts.addedLines + diff2.counts.removedLines > 0);
  // v2 -> v3 只改内容：行级差异非空，字段差异为空。
  const diffContentOnly = diffResourceVersions(resource.id, v2.version.id, v3.version.id);
  assert.deepEqual(diffContentOnly.fields, []);
  assert.ok(diffContentOnly.lines.some((line) => line.type === 'add'));

  assertHttpError(
    () => diffResourceVersions(resource.id, v3.version.id, v2.version.id),
    400,
    'invalid_range'
  );
  assertHttpError(
    () => diffResourceVersions(resource.id, v2.version.id, v2.version.id),
    400,
    'invalid_range'
  );
  assertHttpError(
    () => diffResourceVersions(resource.id, v1.version.id, 999999),
    404,
    'version_not_found'
  );
  const other = makeResource('raw', { content: 'other\n' });
  const otherVersion = recordResourceVersion(other);
  assertHttpError(
    () => diffResourceVersions(resource.id, v1.version.id, otherVersion.version.id),
    404,
    'version_not_found'
  );
  assertHttpError(
    () => diffResourceVersions(resource.id, 'x', v2.version.id),
    400,
    'invalid_parameter'
  );
});

test('AC-D6-02/03/05 AI 版本、aiFlags、Key 保留与恢复警告', () => {
  const aiResource = makeResourceForAi();
  aiResource.resource = updateResource(aiResource.resource.id, {
    ...aiResource.resource,
    ai: aiResource.ai,
    aiKeyCipher: encryptSecret('sk-live-secret'),
  });
  const v1 = recordResourceVersion(aiResource.resource, {
    source: 'manual',
    actor: '管理员',
  });
  assert.deepEqual(v1.version.aiFlags, { allowPrivate: true, requiresAuth: true });
  const payload1 = storedPayload(versionRows(aiResource.resource.id)[0]);
  assert.equal(JSON.stringify(payload1).includes('sk-live-secret'), false);
  assert.equal(JSON.stringify(payload1).includes('hasKey'), false);
  assert.equal(JSON.stringify(payload1).includes('apiKey'), false);

  // 仅换 AI Key：不生成版本。
  const keyOnly = updateResource(aiResource.resource.id, {
    ...aiResource.resource,
    ai: aiResource.ai,
    aiKeyCipher: encryptSecret('sk-another-secret'),
  });
  const keyOnlyResult = recordVersionSafe(keyOnly, {
    source: 'ai',
    actor: '管理员',
    previousResource: aiResource.resource,
  });
  assert.equal(keyOnlyResult.created, false);
  assert.equal(keyOnlyResult.skipped, 'unchanged');
  assert.equal(versionRows(aiResource.resource.id).length, 1);

  // v2：关闭鉴权、关闭局域网，清空 Key；URL 查询参数含测试敏感串。
  const aiV2 = {
    ...aiResource.ai,
    baseUrl: 'https://api.example.com/v2?token=TEST_SECRET_TOKEN',
    model: 'gpt-4.1',
    auth: 'none',
    allowPrivate: false,
  };
  const second = updateResource(aiResource.resource.id, {
    ...keyOnly,
    ai: aiV2,
    aiKeyCipher: '',
  });
  const v2 = recordResourceVersion(second, {
    source: 'ai',
    actor: '管理员',
    previousResource: keyOnly,
  });
  assert.deepEqual(v2.version.aiFlags, { allowPrivate: false, requiresAuth: false });
  assert.deepEqual(v2.version.summary.changedFields, ['baseUrl', 'model', 'auth', 'allowPrivate']);

  const list = listResourceVersions(aiResource.resource.id);
  assert.deepEqual(list.items.map((item) => item.aiFlags), [
    { allowPrivate: false, requiresAuth: false },
    { allowPrivate: true, requiresAuth: true },
  ]);
  const listText = JSON.stringify(list);
  for (const secret of ['sk-live-secret', 'sk-another-secret', 'TEST_SECRET_TOKEN']) {
    assert.equal(listText.includes(secret), false, `列表不应包含 ${secret}`);
  }
  // 只允许出现字段名 auth（summary.changedFields），不得出现鉴权模式或 Key。
  assert.equal(listText.includes('bearer'), false);
  assert.equal(listText.includes('"none"'), false);
  assert.equal(listText.includes('ai_key'), false);
  assert.equal(listText.includes('apiKey'), false);

  const diff = diffResourceVersions(aiResource.resource.id, v1.version.id, v2.version.id);
  assert.equal(diff.identical, false);
  assert.deepEqual(diff.fields.map((field) => field.key), [
    'baseUrl',
    'model',
    'auth',
    'allowPrivate',
  ]);
  assert.deepEqual(diff.lines, []);
  const diffText = JSON.stringify(diff);
  assert.equal(diffText.includes('TEST_SECRET_TOKEN'), false);
  assert.ok(diffText.includes('token=••••'));
  assert.ok(diff.redaction.applied);
  assert.ok(
    diff.redaction.sensitiveKeys.some((entry) => entry.key === 'token' && entry.changed === true)
  );
  assert.equal(diff.fields.find((field) => field.key === 'model').oldValue, 'gpt-4o');
  assert.equal(diff.fields.find((field) => field.key === 'model').newValue, 'gpt-4.1');

  // 恢复 v1：当前无 Key + 关闭 allowPrivate，两条警告都应出现；Key 不会被恢复。
  const before = findResourceById(aiResource.resource.id);
  const restored = restoreResourceVersion(aiResource.resource.id, v1.version.id, {
    revision: before.revision,
    actor: '管理员',
  });
  assert.equal(restored.version.versionNo, 3);
  assert.equal(restored.version.source, 'restore');
  assert.equal(restored.version.restoredFromVersionNo, 1);
  assert.deepEqual(restored.version.aiFlags, { allowPrivate: true, requiresAuth: true });
  assert.equal(restored.revision, before.revision + 1);
  assert.deepEqual(restored.warnings, [
    '当前没有 API Key，恢复后需重新填写才能调用',
    '该版本允许访问本机/局域网，恢复后会重新开启',
  ]);
  assert.deepEqual(
    Object.keys(restored).sort(),
    ['resourceId', 'revision', 'updatedAt', 'version', 'warnings']
  );
  const restoredText = JSON.stringify(restored);
  for (const secret of ['sk-live-secret', 'TEST_SECRET_TOKEN', 'api.example.com']) {
    assert.equal(restoredText.includes(secret), false, `恢复响应不应包含 ${secret}`);
  }
  const afterRestore = findResourceById(aiResource.resource.id);
  assert.equal(afterRestore.ai.model, 'gpt-4o');
  assert.equal(afterRestore.ai.allowPrivate, true);
  assert.equal(afterRestore.ai.hasKey, false);
  // 旧快照里的 bearer 在恢复时归一为 auto。
  assert.equal(afterRestore.ai.auth, 'auto');
  assert.equal(afterRestore.ai.pricing.request, 0.5);
  assert.equal(afterRestore.revision, before.revision + 1);

  const afterList = listResourceVersions(aiResource.resource.id);
  assert.equal(afterList.currentVersionNo, 3);
  assert.equal(afterList.items[0].isCurrent, true);
  assert.equal(afterList.items.find((item) => item.versionNo === 1).isCurrent, false);
  assert.equal(afterList.items[0].contentHash, v1.version.contentHash);

  // 恢复 v2：目标 requiresAuth=false / allowPrivate=false，不显示两条警告。
  const current = findResourceById(aiResource.resource.id);
  const restoredV2 = restoreResourceVersion(aiResource.resource.id, v2.version.id, {
    revision: current.revision,
    actor: '管理员',
  });
  assert.deepEqual(restoredV2.warnings, []);
  assert.deepEqual(restoredV2.version.aiFlags, { allowPrivate: false, requiresAuth: false });
  assert.equal(restoredV2.version.restoredFromVersionNo, 2);

  // 恢复相同的当前 payload：409 no_change，不生成版本。
  const currentAgain = findResourceById(aiResource.resource.id);
  const beforeCount = versionRows(aiResource.resource.id).length;
  assertHttpError(
    () =>
      restoreResourceVersion(aiResource.resource.id, v2.version.id, {
        revision: currentAgain.revision,
        actor: '管理员',
      }),
    409,
    'no_change'
  );
  assert.equal(versionRows(aiResource.resource.id).length, beforeCount);

  // 过期 revision：409 revision_conflict，内容不变。
  assertHttpError(
    () =>
      restoreResourceVersion(aiResource.resource.id, v1.version.id, {
        revision: currentAgain.revision - 1,
        actor: '管理员',
      }),
    409,
    'revision_conflict'
  );
  assert.equal(findResourceById(aiResource.resource.id).ai.model, 'gpt-4.1');

  // 密文损坏：diff 与恢复均返回 422，当前内容不变。
  db.prepare('UPDATE resource_versions SET payload_encrypted = ? WHERE id = ?').run(
    'v1.broken.broken.broken',
    v1.version.id
  );
  const beforeBroken = findResourceById(aiResource.resource.id);
  assertHttpError(
    () => diffResourceVersions(aiResource.resource.id, v1.version.id, v2.version.id),
    422,
    'payload_invalid'
  );
  assertHttpError(
    () =>
      restoreResourceVersion(aiResource.resource.id, v1.version.id, {
        revision: beforeBroken.revision,
        actor: '管理员',
      }),
    422,
    'payload_invalid'
  );
  assert.equal(findResourceById(aiResource.resource.id).ai.model, 'gpt-4.1');
  assertHttpError(
    () =>
      restoreResourceVersion(aiResource.resource.id, 999999, {
        revision: beforeBroken.revision,
        actor: '管理员',
      }),
    404,
    'version_not_found'
  );
  assertHttpError(
    () =>
      restoreResourceVersion(aiResource.resource.id, v2.version.id, {
        revision: 'x',
        actor: '管理员',
      }),
    400,
    'invalid_parameter'
  );
});

let legacyVersionSeq = 0;
function insertLegacyAiVersion(resourceId, auth, { model = 'snapshot-model' } = {}) {
  legacyVersionSeq += 1;
  const ai = {
    protocol: 'anthropic',
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
    baseUrl: 'https://api.example.com',
    model,
    thinkingPolicy: 'auto',
    allowPrivate: false,
    pricing: {
      input: 0,
      output: 0,
      cacheWrite: 0,
      cacheRead: 0,
      request: 0,
      multiplier: 1,
      configured: false,
    },
  };
  if (auth.include) ai.auth = auth.value;
  const payload = { v: 1, kind: 'ai_model', ai };
  const latest = db
    .prepare('SELECT MAX(version_no) AS n FROM resource_versions WHERE resource_id = ?')
    .get(Number(resourceId));
  const versionNo = (Number(latest?.n) || 0) + 1;
  const result = db
    .prepare(
      `INSERT INTO resource_versions
        (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
         summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, 1, ?, ?)`
    )
    .run(
      Number(resourceId),
      versionNo,
      new Date().toISOString(),
      '历史脚本',
      'manual',
      versionContentBytes(payload),
      versionPayloadHash(payload),
      JSON.stringify({ mode: 'initial' }),
      JSON.stringify(aiFlagsForPayload(payload)),
      encryptSecret(JSON.stringify(payload))
    );
  return { id: Number(result.lastInsertRowid), versionNo, payload };
}

function aiResourceWithAuth(auth, model = 'current-model') {
  return makeResource('ai_model', {
    ai: {
      protocol: 'anthropic',
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      baseUrl: 'https://api.example.com',
      model,
      auth,
      thinkingPolicy: 'auto',
      allowPrivate: false,
      pricing: {
        input: 0,
        output: 0,
        cacheWrite: 0,
        cacheRead: 0,
        request: 0,
        multiplier: 1,
        configured: false,
      },
    },
  });
}

test('AC-1 新版本快照只写 auto / none', () => {
  for (const legacy of ['x-api-key', 'bearer', '', 'foo', 'None']) {
    const payload = buildVersionPayload({
      kind: 'ai_model',
      ai: {
        protocol: 'anthropic',
        baseUrl: 'https://api.example.com',
        model: 'm',
        auth: legacy,
      },
    });
    assert.equal(payload.ai.auth, 'auto', `auth=${JSON.stringify(legacy)}`);
  }
  const none = buildVersionPayload({
    kind: 'ai_model',
    ai: { protocol: 'anthropic', baseUrl: 'https://api.example.com', model: 'm', auth: 'none' },
  });
  assert.equal(none.ai.auth, 'none');

  const missing = buildVersionPayload({
    kind: 'ai_model',
    ai: { protocol: 'anthropic', baseUrl: 'https://api.example.com', model: 'm' },
  });
  assert.equal(missing.ai.auth, 'auto');
});

test('AC-3 恢复旧鉴权方式快照：资源行与新快照归一，旧版本行保持原值', () => {
  const cases = [
    { include: true, value: 'x-api-key', expected: 'auto', requiresAuth: true },
    { include: true, value: 'bearer', expected: 'auto', requiresAuth: true },
    { include: false, value: undefined, expected: 'auto', requiresAuth: true },
    { include: true, value: '', expected: 'auto', requiresAuth: true },
    { include: true, value: 'foo', expected: 'auto', requiresAuth: true },
    { include: true, value: 'none', expected: 'none', requiresAuth: false },
  ];

  for (const item of cases) {
    // 当前生效值与快照不同，确保每次恢复都真实发生。
    const currentAuth = item.expected === 'none' ? 'auto' : 'none';
    const resource = aiResourceWithAuth(currentAuth);
    const legacy = insertLegacyAiVersion(resource.id, {
      include: item.include,
      value: item.value,
    });
    const beforeRows = versionRows(resource.id);

    const before = findResourceById(resource.id);
    const restored = restoreResourceVersion(resource.id, legacy.id, {
      revision: before.revision,
      actor: '管理员',
    });

    // 资源行归一。
    assert.equal(
      db.prepare('SELECT ai_auth FROM resources WHERE id = ?').get(resource.id).ai_auth,
      item.expected,
      `auth=${JSON.stringify(item.value)}`
    );
    assert.equal(findResourceById(resource.id).ai.auth, item.expected);

    // 恢复动作生成的新快照只写 auto / none，旧版本行不被改写。
    const rows = versionRows(resource.id);
    assert.equal(rows.length, beforeRows.length + 1);
    const newRow = rows.find((row) => Number(row.id) === restored.version.id);
    assert.equal(newRow.source, 'restore');
    assert.equal(storedPayload(newRow).ai.auth, item.expected);
    for (const oldRow of beforeRows) {
      const after = rows.find((row) => Number(row.id) === Number(oldRow.id));
      assert.ok(after, '旧版本行应保留');
      assert.deepEqual(after, oldRow, '旧版本行内容与 ID 不应改变');
    }
    assert.deepEqual(storedPayload(rows.find((row) => Number(row.id) === legacy.id)), legacy.payload);

    // 版本列表仍可识别历史值：none 不需鉴权，其余需要。
    const list = listResourceVersions(resource.id);
    const legacyItem = list.items.find((entry) => entry.versionNo === legacy.versionNo);
    assert.deepEqual(legacyItem.aiFlags, {
      allowPrivate: false,
      requiresAuth: item.requiresAuth,
    });

    // 差异展示保留历史原值，不归一成 auto。
    const currentRow = rows.find((row) => Number(row.id) === restored.version.id);
    const diff = diffResourceVersions(resource.id, legacy.id, Number(currentRow.id));
    const authField = diff.fields.find((field) => field.key === 'auth');
    if (item.include && item.value !== item.expected) {
      assert.equal(authField.oldValue, item.value, '历史值应原样展示');
      assert.equal(authField.newValue, item.expected);
    }
  }
});

test('AC-3 旧快照仅鉴权原值不同也能恢复为 auto（no_change 用原始快照判断）', () => {
  const resource = aiResourceWithAuth('auto');
  const legacy = insertLegacyAiVersion(resource.id, { include: true, value: 'bearer' }, { model: 'current-model' });
  const before = findResourceById(resource.id);
  const restored = restoreResourceVersion(resource.id, legacy.id, {
    revision: before.revision,
    actor: '管理员',
  });
  assert.equal(restored.version.source, 'restore');
  assert.equal(findResourceById(resource.id).ai.auth, 'auto');
  assert.equal(
    db.prepare('SELECT ai_auth FROM resources WHERE id = ?').get(resource.id).ai_auth,
    'auto'
  );
  const newRow = versionRows(resource.id).find((row) => Number(row.id) === restored.version.id);
  assert.equal(storedPayload(newRow).ai.auth, 'auto');
});

test('AC-D6-05/09 恢复 AI 版本保留当前 Key', () => {
  const { resource, ai } = makeResourceForAi();
  const withKey1 = updateResource(resource.id, {
    ...resource,
    ai,
    aiKeyCipher: encryptSecret('sk-first'),
  });
  const v1 = recordResourceVersion(withKey1, { source: 'manual', actor: '管理员' });
  const withKey2 = updateResource(resource.id, {
    ...withKey1,
    ai: { ...ai, model: 'gpt-4.1' },
    aiKeyCipher: encryptSecret('sk-second'),
  });
  const v2 = recordResourceVersion(withKey2, {
    source: 'manual',
    actor: '管理员',
    previousResource: withKey1,
  });
  const current = findResourceById(resource.id);
  // 恢复 v1 只改模型等版本化字段，不改当前 Key。
  const restored = restoreResourceVersion(resource.id, v1.version.id, {
    revision: current.revision,
    actor: '管理员',
  });
  assert.equal(restored.version.restoredFromVersionNo, 1);
  const row = db.prepare('SELECT ai_key FROM resources WHERE id = ?').get(resource.id);
  assert.equal(decryptSecret(row.ai_key), 'sk-second');
  assert.equal(findResourceById(resource.id).ai.model, 'gpt-4o');
  assert.notEqual(v2.version.id, restored.version.id);
});

test('AC-D6-09 书源 header/密钥/来源 URL 加密保存，响应与恢复脱敏', () => {
  const secrets = {
    header: 'TEST_SECRET_HEADER_VALUE',
    header2: 'TEST_SECRET_HEADER_VALUE_2',
    token: 'TEST_SECRET_TOKEN',
    apiKey: 'TEST_SECRET_APIKEY',
    authorization: 'TEST_SECRET_AUTHORIZATION',
    cookie: 'TEST_SECRET_COOKIE',
    sourceUrl: 'TEST_SECRET_SOURCE_URL',
    accessToken: 'TEST_SECRET_ACCESS_TOKEN',
    js: 'TEST_JS_SECRET_VALUE',
  };
  function bookContent(versionTag) {
    return JSON.stringify(
      [
        {
          name: '测试书源',
          bookSourceUrl: `https://example.com/api?token=${secrets.token}&api_key=${secrets.apiKey}`,
          header: {
            Authorization: versionTag === 1 ? secrets.header : secrets.header2,
            Cookie: secrets.cookie,
            'X-Api-Key': secrets.apiKey,
            'X-Script': `@js:Java.ajax("${secrets.js}")`,
          },
          authorization: secrets.authorization,
          cookie: secrets.cookie,
          api_key: secrets.apiKey,
          source_url: `https://example.com/secret?access_token=${secrets.sourceUrl}`,
          accessToken: secrets.accessToken,
        },
      ],
      null,
      2
    );
  }

  const resource = makeResource('legado_book_source', { content: bookContent(1) });
  const v1 = recordResourceVersion(resource, { source: 'manual', actor: '管理员' });
  const changed = updateResource(resource.id, { ...resource, content: bookContent(2) });
  const v2 = recordResourceVersion(changed, {
    source: 'manual',
    actor: '管理员',
    previousResource: resource,
  });
  assert.notEqual(v1.version.contentHash, v2.version.contentHash);
  assert.equal(v2.version.summary.mode, 'items');
  assert.equal(v2.version.summary.modified, 1);
  assert.equal(v2.version.summary.added, 0);
  assert.equal(v2.version.summary.removed, 0);

  const rawRows = versionRows(resource.id);
  for (const row of rawRows) {
    assert.match(row.payload_encrypted, /^v1\./);
    for (const secret of Object.values(secrets)) {
      assert.equal(row.payload_encrypted.includes(secret), false, `密文不应包含 ${secret}`);
      assert.equal(row.summary.includes(secret), false, `摘要不应包含 ${secret}`);
    }
  }
  // 密文可解密出完整 header，保证恢复后书源可用。
  assert.equal(storedPayload(rawRows[0]).content, bookContent(1));

  const list = listResourceVersions(resource.id);
  const listText = JSON.stringify(list);
  for (const secret of Object.values(secrets)) {
    assert.equal(listText.includes(secret), false, `列表不应包含 ${secret}`);
  }
  assert.equal(listText.includes('"content"'), false);

  const diff = diffResourceVersions(resource.id, v1.version.id, v2.version.id);
  const diffText = JSON.stringify(diff);
  for (const secret of Object.values(secrets)) {
    assert.equal(diffText.includes(secret), false, `diff 不应包含 ${secret}`);
  }
  assert.equal(diff.identical, false);
  assert.equal(diff.truncated, false);
  assert.ok(diff.counts.addedLines + diff.counts.removedLines > 0);
  assert.ok(diff.lines.some((line) => line.sensitive === true));
  assert.ok(diff.lines.some((line) => line.text.includes('••••')));
  for (const key of ['header', 'authorization', 'cookie', 'api_key', 'source_url', 'accessToken']) {
    assert.ok(diffText.includes(key), `diff 应保留键名 ${key}`);
  }
  assert.ok(diffText.includes('token=••••'));
  assert.ok(diff.redaction.applied);
  for (const key of ['header', 'authorization', 'cookie', 'api_key', 'source_url', 'accessToken']) {
    assert.ok(
      diff.redaction.sensitiveKeys.some((entry) => entry.key === key),
      `sensitiveKeys 应包含 ${key}`
    );
  }
  assert.equal(
    diff.redaction.sensitiveKeys.find((entry) => entry.key === 'header').changed,
    true
  );
  // URL 查询参数在两版中相同，但键仍被识别并脱敏，changed 为 false。
  assert.equal(
    diff.redaction.sensitiveKeys.find((entry) => entry.key === 'token').changed,
    false
  );

  const before = findResourceById(resource.id);
  const restored = restoreResourceVersion(resource.id, v1.version.id, {
    revision: before.revision,
    actor: '管理员',
  });
  const restoredText = JSON.stringify(restored);
  for (const secret of Object.values(secrets)) {
    assert.equal(restoredText.includes(secret), false, `恢复响应不应包含 ${secret}`);
  }
  assert.equal(restoredText.includes('"content"'), false);
  assert.equal(restoredText.includes('sourceUrl'), false);
  assert.equal(restoredText.includes('accessToken'), false);
  assert.equal(restored.version.restoredFromVersionNo, 1);

  // 登录态资源内容包含 header 原文，恢复正确；版本列表/diff 仍脱敏。
  const after = findResourceById(resource.id);
  assert.equal(after.content, bookContent(1));
  assert.ok(after.content.includes(secrets.header));
  const afterListText = JSON.stringify(listResourceVersions(resource.id));
  for (const secret of Object.values(secrets)) {
    assert.equal(afterListText.includes(secret), false, `恢复后列表不应包含 ${secret}`);
  }
  const afterDiff = diffResourceVersions(resource.id, v2.version.id, restored.version.id);
  const afterDiffText = JSON.stringify(afterDiff);
  for (const secret of Object.values(secrets)) {
    assert.equal(afterDiffText.includes(secret), false, `恢复后 diff 不应包含 ${secret}`);
  }
  assert.ok(afterDiffText.includes('••••'));
});

test('AC-D6-04/09 URL 用户信息脱敏：JSON 值内、多个 URL、查询参数与原有开头场景', () => {
  // JSON 行内 URL：前缀有缩进、键名与引号，userinfo 必须整体替换，查询参数仍脱敏。
  const jsonLine =
    '    "bookSourceUrl": "https://bookuser:TEST_USERINFO_PASSWORD@example.com/api?token=TEST_USERINFO_TOKEN&x=1",';
  const jsonResult = redactUrlsInText(jsonLine);
  assert.equal(jsonResult.changed, true);
  assert.equal(jsonResult.text.includes('TEST_USERINFO_PASSWORD'), false);
  assert.equal(jsonResult.text.includes('bookuser'), false);
  assert.equal(jsonResult.text.includes('TEST_USERINFO_TOKEN'), false);
  assert.ok(
    jsonResult.text.includes('https://••••@example.com/api?token=••••&x=1'),
    jsonResult.text
  );
  assert.ok(jsonResult.text.startsWith('    "bookSourceUrl": "'), '保留 JSON 前缀');
  assert.ok(jsonResult.text.endsWith('",'), '保留 JSON 引号与尾随逗号');

  // 同一行多个 URL，每个都要处理 userinfo 与查询参数。
  const multi =
    'a=https://user1:TEST_USERINFO_PASSWORD@h1.example/x?token=TEST_TOKEN_A ' +
    'b=https://user2:TEST_USERINFO_PASSWORD_2@h2.example/y?key=TEST_TOKEN_B';
  const multiResult = redactUrlsInText(multi);
  for (const secret of [
    'TEST_USERINFO_PASSWORD',
    'TEST_USERINFO_PASSWORD_2',
    'TEST_TOKEN_A',
    'TEST_TOKEN_B',
  ]) {
    assert.equal(multiResult.text.includes(secret), false, `不应包含 ${secret}`);
  }
  assert.ok(multiResult.text.includes('https://••••@h1.example/x?token=••••'), multiResult.text);
  assert.ok(multiResult.text.includes('https://••••@h2.example/y?key=••••'), multiResult.text);

  // 原始场景：URL 位于文本开头、无查询参数、仅有用户名。
  const start = redactUrlsInText('https://onlyuser@example.com/path');
  assert.equal(start.changed, true);
  assert.equal(start.text, 'https://••••@example.com/path');
  const noQuery = redactUrlsInText('https://user:TEST_USERINFO_PASSWORD@example.com/path');
  assert.equal(noQuery.changed, true);
  assert.equal(noQuery.text, 'https://••••@example.com/path');

  // 不含敏感用户信息/参数的 URL 保持原样，避免误伤普通文本。
  const plain = redactUrlsInText('see https://example.com/a?foo=bar and hello');
  assert.equal(plain.changed, false);
  assert.equal(plain.text, 'see https://example.com/a?foo=bar and hello');
});

test('AC-D6-10 版本弹窗从 ui.js 导入 confirmDialog，409 脏编辑器刷新路径可用', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = fs.readFileSync(path.join(root, 'public/js/versions.js'), 'utf8');
  const ui = fs.readFileSync(path.join(root, 'public/js/ui.js'), 'utf8');
  const importMatch = source.match(/import\s*{([^}]*?)}\s*from\s*'\.\/ui\.js';/);
  assert.ok(importMatch, 'versions.js 应导入 ui.js');
  const imported = importMatch[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
  assert.ok(imported.includes('confirmDialog'), `ui.js 导入缺少 confirmDialog：${imported.join(',')}`);
  assert.match(ui, /export function confirmDialog\(/, 'ui.js 应导出 confirmDialog');
  assert.match(source, /await confirmDialog\(/, '应存在 confirmDialog 调用');
});

test('AC-D6-02 来源同步生成 sync 版本；无变化/写入失败不影响同步', async () => {
  const resource = makeResource('raw', {
    content: 'sync-old\n',
    sourceUrl: 'https://1.1.1.1/config.txt',
    sourceAutoUpdate: true,
    sourceInterval: 300,
  });
  const v1 = recordResourceVersion(resource, { source: 'manual', actor: '管理员' });
  const markDue = () => {
    db.prepare('UPDATE resources SET source_checked_at = ? WHERE id = ?').run(
      new Date(Date.now() - 3600 * 1000).toISOString(),
      resource.id
    );
  };
  const originalFetch = globalThis.fetch;
  let payload = 'sync-new\n';
  globalThis.fetch = async () =>
    new Response(payload, {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  try {
    markDue();
    const stats = await syncDueResources();
    assert.equal(stats.updated, 1);
    const list = listResourceVersions(resource.id);
    assert.equal(list.total, 2);
    assert.equal(list.items[0].source, 'sync');
    assert.equal(list.items[0].actor, 'system');
    assert.equal(list.items[0].summary.mode, 'lines');
    assert.equal(list.currentVersionNo, 2);
    assert.equal(findResourceById(resource.id).content, 'sync-new\n');

    markDue();
    const unchanged = await syncDueResources();
    assert.equal(unchanged.updated, 0);
    assert.equal(listResourceVersions(resource.id).total, 2);

    // 同步成功后版本写入失败：内容仍更新，只记日志。
    db.exec(
      `CREATE TRIGGER fail_sync_version_insert
         BEFORE INSERT ON resource_versions
       BEGIN
         SELECT RAISE(ABORT, 'sync version failure');
       END;`
    );
    payload = 'sync-trigger\n';
    markDue();
    const withFailure = await syncDueResources();
    assert.equal(withFailure.updated, 1);
    assert.equal(findResourceById(resource.id).content, 'sync-trigger\n');
    assert.equal(listResourceVersions(resource.id).total, 2);
  } finally {
    globalThis.fetch = originalFetch;
    db.exec('DROP TRIGGER IF EXISTS fail_sync_version_insert');
  }
});

test('AC-D6-01/02 版本写入失败后回退到已记录内容仍生成版本；无变化不重复', () => {
  const resource = makeResource('raw', { content: 'alpha\n' });
  recordResourceVersion(resource, { source: 'manual', actor: '管理员' });

  db.exec(
    `CREATE TRIGGER fail_revert_version_insert
       BEFORE INSERT ON resource_versions
     BEGIN
       SELECT RAISE(ABORT, 'revert version failure');
     END;`
  );
  try {
    // 内容 B 生效但版本写入失败：保存主流程成功，只有 1 条历史。
    const beta = updateResource(resource.id, { ...resource, content: 'beta\n' });
    const failed = recordVersionSafe(beta, {
      source: 'manual',
      actor: '管理员',
      previousResource: resource,
    });
    assert.equal(failed.created, false);
    assert.equal(failed.skipped, 'failed');
    assert.equal(failed.warning, '本次保存未生成版本');
    assert.equal(versionRows(resource.id).length, 1);

    // 内容仍未变化地再次保存 B：与更新前内容一致，不生成重复版本。
    const betaAgain = updateResource(resource.id, { ...beta, content: 'beta\n' });
    const skipped = recordResourceVersion(betaAgain, {
      source: 'manual',
      actor: '管理员',
      previousResource: beta,
    });
    assert.equal(skipped.skipped, 'unchanged');
    assert.equal(versionRows(resource.id).length, 1);
  } finally {
    db.exec('DROP TRIGGER IF EXISTS fail_revert_version_insert');
  }

  // 回退到 A：与更新前内容 B 比较，属于真实变化，必须补记 B→A。
  const betaNow = findResourceById(resource.id);
  assert.equal(betaNow.content, 'beta\n');
  const alphaAgain = updateResource(resource.id, { ...betaNow, content: 'alpha\n' });
  const reverted = recordResourceVersion(alphaAgain, {
    source: 'manual',
    actor: '管理员',
    previousResource: betaNow,
  });
  assert.equal(reverted.created, true);
  assert.equal(reverted.version.versionNo, 2);
  assert.equal(reverted.version.source, 'manual');

  const list = listResourceVersions(resource.id);
  assert.equal(list.total, 2);
  assert.equal(list.currentVersionNo, 2);
  assert.equal(list.items[0].versionNo, 2);
  assert.equal(list.items[0].summary.mode, 'lines');
  assert.equal(list.items[0].summary.addedLines, 1);
  assert.equal(list.items[0].summary.removedLines, 1);

  // 仅元数据变化（名称）不影响版本化 payload，不生成版本。
  const renamed = updateResource(resource.id, { ...alphaAgain, name: '重命名后的资源' });
  const metadataOnly = recordResourceVersion(renamed, {
    source: 'manual',
    actor: '管理员',
    previousResource: alphaAgain,
  });
  assert.equal(metadataOnly.skipped, 'unchanged');
  assert.equal(listResourceVersions(resource.id).total, 2);
});

test('AC-D6-07 保留策略：数量/天数/批次/保底/级联与设置校验', () => {
  // 默认值与校验。
  assert.deepEqual(readVersionRetention(), { count: 50, days: 180 });
  const settings = getSettingsForClient();
  assert.equal(settings.versionRetentionCount, 50);
  assert.equal(settings.versionRetentionDays, 180);
  assert.equal(
    validateVersionRetention({ versionRetentionCount: 10, versionRetentionDays: 30 }).ok,
    true
  );
  for (const input of [
    { versionRetentionCount: 9 },
    { versionRetentionCount: 201 },
    { versionRetentionCount: 1.5 },
    { versionRetentionDays: 29 },
    { versionRetentionDays: 366 },
    { versionRetentionDays: 'x' },
  ]) {
    assert.equal(validateVersionRetention(input).ok, false, JSON.stringify(input));
  }
  updateSettings({ versionRetentionCount: 25, versionRetentionDays: 90 });
  assert.deepEqual(readVersionRetention(), { count: 25, days: 90 });
  updateSettings({ versionRetentionCount: 5, versionRetentionDays: 10 });
  assert.deepEqual(readVersionRetention(), { count: 25, days: 90 });
  updateSettings({ versionRetentionCount: 20 });
  assert.deepEqual(readVersionRetention(), { count: 20, days: 90 });
  updateSettings({ versionRetentionCount: 50, versionRetentionDays: 180 });

  // 数量超限：只保留最新 N 个，版本号不重排。
  const resource = makeResource('raw');
  for (let i = 0; i < 25; i += 1) {
    recordResourceVersion(
      { ...resource, content: `line ${i}\n` },
      { source: 'manual', actor: '管理员', now: new Date().toISOString() }
    );
  }
  const removed = cleanupResourceVersions(resource.id, { count: 10, days: 365 });
  assert.equal(removed, 15);
  const kept = versionRows(resource.id).map((row) => row.version_no);
  assert.deepEqual(kept, [16, 17, 18, 19, 20, 21, 22, 23, 24, 25]);
  assert.equal(findResourceById(resource.id).content, 'alpha\nbeta\n');

  // 天数超限：即便数量未超也删除，且始终保留最新 1 个。
  const oldResource = makeResource('raw');
  const oldTime = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000).toISOString();
  for (let i = 1; i <= 3; i += 1) {
    recordResourceVersion(
      { ...oldResource, content: `old ${i}\n` },
      { source: 'manual', actor: '管理员', now: oldTime }
    );
  }
  assert.equal(cleanupResourceVersions(oldResource.id, { count: 50, days: 180 }), 2);
  assert.deepEqual(versionRows(oldResource.id).map((row) => row.version_no), [3]);

  // 1200+ 条：分批（每批 500）清到策略上限，且最新 1 个始终保留。
  const bulk = makeResource('raw');
  const insert = db.prepare(
    `INSERT INTO resource_versions
      (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
       summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
     VALUES (?, ?, ?, 'system', 'manual', 1, ?, '{}', NULL, 1, NULL, 'v1.x.y.z')`
  );
  db.exec('BEGIN IMMEDIATE');
  try {
    for (let i = 1; i <= 1200; i += 1) {
      insert.run(
        bulk.id,
        i,
        new Date(Date.now() - (1201 - i) * 1000).toISOString(),
        `hash-${i}-${bulk.id}`
      );
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  const bulkRemoved = cleanupResourceVersions(bulk.id, { count: 50, days: 365 });
  assert.equal(bulkRemoved, 1150);
  const bulkKept = versionRows(bulk.id).map((row) => row.version_no);
  assert.equal(bulkKept.length, 50);
  assert.equal(bulkKept[0], 1151);
  assert.equal(bulkKept[49], 1200);
  assert.equal(findResourceById(bulk.id).content, 'alpha\nbeta\n');

  // 全库清理只影响版本表。
  const all = cleanupAllResourceVersions({ count: 50, days: 180 });
  assert.ok(all.removed >= 0);
  assert.equal(all.failed, 0);
  assert.equal(findResourceById(resource.id).content, 'alpha\nbeta\n');

  // 删除资源级联删除版本。
  const cascade = makeResource('raw');
  recordResourceVersion(cascade, { source: 'manual', actor: '管理员' });
  recordResourceVersion(cascade, { source: 'manual', actor: '管理员', now: new Date().toISOString() });
  // 相同内容不会产生第二个版本，这里直接插入一条模拟历史。
  db.prepare(
    `INSERT INTO resource_versions
      (resource_id, version_no, created_at, actor, source, content_bytes, content_hash,
       summary, restored_from_version_no, payload_version, ai_flags, payload_encrypted)
     VALUES (?, 2, ?, 'system', 'manual', 1, ?, '{}', NULL, 1, NULL, 'v1.x.y.z')`
  ).run(cascade.id, new Date().toISOString(), `cascade-hash-${cascade.id}`);
  deleteResource(cascade.id);
  assert.equal(versionRows(cascade.id).length, 0);
});

test('AC-D6-08 迁移：版本表与索引幂等存在', () => {
  const columns = db.prepare('PRAGMA table_info(resource_versions)').all().map((row) => row.name);
  for (const name of [
    'id',
    'resource_id',
    'version_no',
    'created_at',
    'actor',
    'source',
    'content_bytes',
    'content_hash',
    'summary',
    'restored_from_version_no',
    'payload_version',
    'ai_flags',
    'payload_encrypted',
  ]) {
    assert.ok(columns.includes(name), `缺少列 ${name}`);
  }
  const indexes = db.prepare('PRAGMA index_list(resource_versions)').all().map((row) => row.name);
  assert.ok(indexes.includes('idx_resource_versions_resource'));
  assert.ok(indexes.includes('idx_resource_versions_hash'));
  assert.ok(indexes.includes('idx_resource_versions_created'));

  // 再执行一次建表 SQL（等价重复启动）不报错、不丢数据。
  const existing = db
    .prepare('SELECT COUNT(*) AS count FROM resource_versions')
    .get().count;
  db.exec(`
    CREATE TABLE IF NOT EXISTS resource_versions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      resource_id INTEGER NOT NULL,
      version_no INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL,
      content_bytes INTEGER NOT NULL DEFAULT 0,
      content_hash TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '{}',
      restored_from_version_no INTEGER,
      payload_version INTEGER NOT NULL DEFAULT 1,
      ai_flags TEXT,
      payload_encrypted TEXT NOT NULL DEFAULT '',
      FOREIGN KEY(resource_id) REFERENCES resources(id) ON DELETE CASCADE,
      UNIQUE(resource_id, version_no)
    );
    CREATE INDEX IF NOT EXISTS idx_resource_versions_resource
      ON resource_versions(resource_id, version_no DESC);
  `);
  assert.equal(
    db.prepare('SELECT COUNT(*) AS count FROM resource_versions').get().count,
    existing
  );
});

test('AC-D6-01 版本写入失败不阻断保存并返回 warning，日志不含敏感内容', () => {
  const resource = makeResource('raw', { content: 'before\n' });
  recordVersionSafe(resource, { source: 'manual', actor: '管理员' });
  db.exec(
    `CREATE TRIGGER fail_resource_version_insert
       BEFORE INSERT ON resource_versions
     BEGIN
       SELECT RAISE(ABORT, 'TEST_SECRET_SQL_MESSAGE');
     END;`
  );
  const logs = [];
  const originalWarn = console.warn;
  console.warn = (...args) => logs.push(args.join(' '));
  try {
    const updated = updateResource(resource.id, {
      ...resource,
      content: 'after\n',
    });
    const result = recordVersionSafe(updated, {
      source: 'manual',
      actor: '管理员',
      previousResource: resource,
    });
    assert.equal(result.created, false);
    assert.equal(result.skipped, 'failed');
    assert.equal(result.warning, '本次保存未生成版本');
    assert.equal(findResourceById(resource.id).content, 'after\n');
    assert.equal(versionRows(resource.id).length, 1);
  } finally {
    console.warn = originalWarn;
    db.exec('DROP TRIGGER IF EXISTS fail_resource_version_insert');
  }
  const logText = logs.join('\n');
  assert.equal(logText.includes('TEST_SECRET_SQL_MESSAGE'), false);
  assert.equal(logText.includes('after'), false);
  assert.ok(logText.includes('版本写入失败'));
});

test('AC-D6-01/03 buildVersionPayload 只包含版本化字段', () => {
  const raw = {
    id: 1,
    kind: 'raw',
    content: 'x',
    name: 'name',
    slug: 'slug',
    description: 'desc',
    enabled: false,
    accessToken: 'token',
    sourceUrl: 'https://example.com/?token=secret',
    interval: 1,
  };
  assert.deepEqual(buildVersionPayload(raw), { v: 1, kind: 'raw', content: 'x' });

  const rules = {
    kind: 'mihomo_rules',
    ruleType: 'replace',
    behavior: 'classical',
    format: 'text',
    content: '[]',
  };
  assert.deepEqual(buildVersionPayload(rules), {
    v: 1,
    kind: 'rules',
    ruleType: 'replace',
    behavior: 'classical',
    format: 'text',
    content: '[]',
  });

  const ai = {
    kind: 'ai_model',
    content: 'ignored',
    ai: {
      protocol: 'openai',
      endpoints: [{ type: 'chat', path: '/v1/chat/completions', method: 'post' }],
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o',
      auth: 'bearer',
      thinkingPolicy: 'auto',
      allowPrivate: false,
      apiKey: 'sk-should-not-appear',
      hasKey: true,
      pricing: { input: 1, request: 2.5, configured: true },
    },
  };
  const aiPayload = buildVersionPayload(ai);
  assert.equal(JSON.stringify(aiPayload).includes('sk-should-not-appear'), false);
  assert.equal(JSON.stringify(aiPayload).includes('hasKey'), false);
  assert.deepEqual(aiPayload.ai.endpoints, [
    { type: 'chat', path: '/v1/chat/completions', method: 'POST' },
  ]);
  assert.equal(aiPayload.ai.pricing.multiplier, 1);
  assert.equal(aiPayload.ai.pricing.request, 2.5);
  // 旧版本 payload 没有 request 字段时按 0 处理。
  assert.equal(
    buildVersionPayload({ ...ai, ai: { ...ai.ai, pricing: { input: 1 } } }).ai.pricing.request,
    0
  );
  assert.equal(
    versionPayloadHash(buildVersionPayload(raw)),
    versionPayloadHash(buildVersionPayload({ ...raw, name: '另一个名称', enabled: true }))
  );
});

test('AC-D6-02 旧版本 payload 缺少请求价格时恢复为 0 并写回', () => {
  const { resource, ai } = makeResourceForAi();
  // 当前请求价改为 2，确保恢复动作确实把旧 payload 的缺省 0 写回数据库。
  const changed = updateResource(resource.id, {
    ...resource,
    ai: { ...ai, pricing: { ...ai.pricing, request: 2 } },
  });
  assert.equal(findResourceById(resource.id).ai.pricing.request, 2);
  const version = recordResourceVersion(changed, { source: 'ai', actor: '管理员' });
  assert.equal(version.created, true);
  const [row] = versionRows(resource.id);
  const payload = JSON.parse(decryptSecret(row.payload_encrypted));
  assert.equal(payload.ai.pricing.request, 2);
  delete payload.ai.pricing.request;
  db.prepare(
    'UPDATE resource_versions SET payload_encrypted = ?, content_hash = ? WHERE id = ?'
  ).run(encryptSecret(JSON.stringify(payload)), versionPayloadHash(payload), row.id);

  const before = findResourceById(resource.id);
  const restored = restoreResourceVersion(resource.id, version.version.id, {
    revision: before.revision,
    actor: '管理员',
  });
  assert.equal(restored.version.restoredFromVersionNo, 1);
  assert.equal(findResourceById(resource.id).ai.pricing.request, 0);
  // 恢复生成的版本保留目标快照原样；旧 payload 再读取时仍按 0 处理。
  const [, restoredRow] = versionRows(resource.id);
  const restoredPayload = JSON.parse(decryptSecret(restoredRow.payload_encrypted));
  assert.equal(restoredPayload.ai.pricing.request, undefined);
  assert.equal(buildVersionPayload(findResourceById(resource.id)).ai.pricing.request, 0);
});

test('AC-4 版本快照保留计费方式/表达式，旧快照恢复降级并提示', () => {
  // 新快照：合法 mode/expression 原样写入；未知 mode / 非字符串表达式归一。
  const base = makeResource('ai_model');
  const normalized = buildVersionPayload({
    ...base,
    ai: {
      ...base.ai,
      pricing: {
        ...base.ai.pricing,
        mode: 'per_request',
        expression: 'fixed(0.01)',
      },
    },
  });
  assert.equal(normalized.ai.pricing.mode, 'per_request');
  assert.equal(normalized.ai.pricing.expression, 'fixed(0.01)');

  const invalid = buildVersionPayload({
    ...base,
    ai: {
      ...base.ai,
      pricing: { ...base.ai.pricing, mode: 'token', expression: 42 },
    },
  });
  assert.equal(invalid.ai.pricing.mode, 'usage');
  assert.equal(invalid.ai.pricing.expression, '');

  const missing = buildVersionPayload({
    ...base,
    ai: { ...base.ai, pricing: { ...base.ai.pricing } },
  });
  assert.equal(missing.ai.pricing.mode, 'usage');
  assert.equal(missing.ai.pricing.expression, '');

  // diff：mode/expression 单独成行，其它价格字段仍合并为“计费”。
  const resource = makeResource('ai_model');
  const v1 = recordResourceVersion(resource, { source: 'manual', actor: '管理员' });
  const changed = updateResource(resource.id, {
    ...resource,
    ai: {
      ...resource.ai,
      pricing: {
        ...resource.ai.pricing,
        mode: 'expression',
        expression: 'tier("peak", fixed(0.02))',
      },
    },
  });
  const v2 = recordResourceVersion(changed, { source: 'manual', actor: '管理员' });
  const modeDiff = diffResourceVersions(resource.id, v1.version.id, v2.version.id);
  const modeField = modeDiff.fields.find((field) => field.key === 'pricing.mode');
  const expressionField = modeDiff.fields.find((field) => field.key === 'pricing.expression');
  assert.equal(modeField.label, '计费方式');
  assert.equal(modeField.oldValue, 'usage');
  assert.equal(modeField.newValue, 'expression');
  assert.equal(expressionField.label, '计费表达式');
  assert.equal(expressionField.oldValue, '');
  assert.equal(expressionField.newValue, 'tier("peak", fixed(0.02))');
  assert.equal(
    modeDiff.fields.some((field) => field.key === 'pricing'),
    false,
    '仅 mode/expression 变化时不应产生“计费”汇总行'
  );

  // 旧快照（1.27 及更早）没有 mode/expression：恢复为按量 + 空表达式并提示。
  const legacyResource = makeResource('ai_model');
  const current = findResourceById(legacyResource.id);
  updateResource(legacyResource.id, {
    ...current,
    ai: {
      ...current.ai,
      pricing: {
        ...current.ai.pricing,
        mode: 'expression',
        expression: 'fixed(1)',
      },
    },
  });
  const legacy = insertLegacyAiVersion(legacyResource.id, { include: true, value: 'none' });
  const before = findResourceById(legacyResource.id);
  const restored = restoreResourceVersion(legacyResource.id, legacy.id, {
    revision: before.revision,
    actor: '管理员',
  });
  assert.ok(
    restored.warnings.includes('该版本早于表达式计费，计费方式已恢复为按量，表达式已清空'),
    JSON.stringify(restored.warnings)
  );
  const after = findResourceById(legacyResource.id);
  assert.equal(after.ai.pricing.mode, 'usage');
  assert.equal(after.ai.pricing.expression, '');
  const newRow = versionRows(legacyResource.id).find(
    (row) => Number(row.id) === restored.version.id
  );
  // 恢复动作生成的新版本行保留目标旧快照原样（缺少字段）；
  // 当前资源行与后续新快照按 usage / 空表达式处理。
  assert.equal(storedPayload(newRow).ai.pricing.mode, undefined);
  assert.equal(storedPayload(newRow).ai.pricing.expression, undefined);
  assert.equal(buildVersionPayload(after).ai.pricing.mode, 'usage');
  assert.equal(buildVersionPayload(after).ai.pricing.expression, '');
});

/* ---------------------- 真实 DOM 运行时冒烟（Chrome + CDP） ---------------------- */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function which(name) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* 继续查找 */
    }
  }
  return null;
}

function findChrome() {
  const candidates = [process.env.CHROME_BIN, process.env.CHROME_PATH].filter(Boolean);
  const playwrightRoot = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const dir of fs.readdirSync(playwrightRoot)) {
      candidates.push(
        path.join(playwrightRoot, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell')
      );
      candidates.push(path.join(playwrightRoot, dir, 'chrome-linux', 'chrome'));
    }
  } catch {
    /* 未安装 playwright 浏览器 */
  }
  for (const name of [
    'chromium',
    'chromium-browser',
    'google-chrome',
    'google-chrome-stable',
    'chrome-headless-shell',
  ]) {
    const found = which(name);
    if (found) candidates.push(found);
  }
  return (
    candidates.find((candidate) => {
      try {
        return fs.statSync(candidate).isFile();
      } catch {
        return false;
      }
    }) || null
  );
}

class CDP {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (message.id) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(`${message.error.code}: ${message.error.message}`));
        else pending.resolve(message.result);
        return;
      }
      for (const listener of this.listeners.get(message.method) || []) listener(message.params);
    });
  }

  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('CDP websocket error')), { once: true });
    });
    return new CDP(ws);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, handler) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(handler);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

const chromePath = findChrome();

test(
  'AC-D6-10 版本历史真实 DOM：列表、恢复确认、409 刷新、路由切换关闭',
  { skip: chromePath ? false : '未找到 Chrome；设置 CHROME_BIN 后重跑', timeout: 120_000 },
  async (t) => {
    const uiDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-versions-ui-'));
    const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-versions-profile-'));
    const exceptions = [];
    const consoleErrors = [];
    let server = null;
    let chrome = null;
    let cdp = null;
    let base = '';

    const evalJs = async (expression) => {
      const result = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (result.exceptionDetails) {
        const description =
          result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'eval failed';
        throw new Error(`EVAL: ${description}`);
      }
      return result.result.value;
    };

    const waitFor = async (expression, { timeout = 15_000, label = expression } = {}) => {
      const started = Date.now();
      let lastError = null;
      while (Date.now() - started < timeout) {
        try {
          if (await evalJs(expression)) return;
        } catch (err) {
          lastError = err;
        }
        await sleep(100);
      }
      const details = exceptions.length ? `；页面异常：${exceptions.join(' | ')}` : '';
      throw new Error(
        `等待超时：${label}${lastError ? `（${lastError.message}）` : ''}${details}`
      );
    };

    const navigate = async (url, waitExpression) => {
      await cdp.send('Page.navigate', { url });
      await waitFor('document.readyState === "complete"', {
        timeout: 20_000,
        label: 'readyState complete',
      });
      if (waitExpression) await waitFor(waitExpression, { label: waitExpression });
    };

    const pageFetch = (pathname, options = {}) =>
      evalJs(`(async () => {
        const res = await fetch(${JSON.stringify(pathname)}, {
          method: ${JSON.stringify(options.method || 'GET')},
          headers: ${JSON.stringify(options.body ? { 'Content-Type': 'application/json' } : {})},
          body: ${options.body ? JSON.stringify(JSON.stringify(options.body)) : 'undefined'}
        });
        const text = await res.text();
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch { data = null; }
        return { status: res.status, data, text };
      })()`);

    try {
      const port = await freePort();
      base = `http://127.0.0.1:${port}`;
      server = spawn(process.execPath, ['--no-warnings', 'server.js'], {
        cwd: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'),
        env: {
          ...process.env,
          DATA_DIR: uiDataDir,
          PORT: String(port),
          HOST: '127.0.0.1',
          SUBSTORE_EMBEDDED: 'false',
          ADMIN_PASSWORD: '',
          AI_THINKING_MODE: 'off',
          PROXY_SECRET: '',
        },
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      });
      let serverError = '';
      server.stderr.on('data', (chunk) => {
        serverError += chunk;
      });
      for (let i = 0; i < 300; i += 1) {
        try {
          const response = await fetch(`${base}/health`);
          if (response.ok) break;
        } catch {
          /* 等待启动 */
        }
        if (server.exitCode !== null) throw new Error(`临时服务提前退出：${serverError}`);
        await sleep(100);
        if (i === 299) throw new Error(`临时服务未就绪：${serverError}`);
      }

      const debugPort = await freePort();
      chrome = spawn(
        chromePath,
        [
          '--headless',
          '--no-sandbox',
          '--disable-gpu',
          '--disable-dev-shm-usage',
          '--no-proxy-server',
          '--no-first-run',
          '--no-default-browser-check',
          `--remote-debugging-port=${debugPort}`,
          `--user-data-dir=${profileDir}`,
          'about:blank',
        ],
        { detached: true, stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true }
      );
      let targets = null;
      for (let i = 0; i < 200; i += 1) {
        try {
          const response = await fetch(`http://127.0.0.1:${debugPort}/json/list`);
          if (response.ok) {
            targets = await response.json();
            if (targets.some((item) => item.type === 'page' && item.webSocketDebuggerUrl)) break;
          }
        } catch {
          /* 等待浏览器启动 */
        }
        await sleep(100);
        if (i === 199) throw new Error('Chrome DevTools 未就绪');
      }
      const target = targets.find((item) => item.type === 'page' && item.webSocketDebuggerUrl);
      assert.ok(target, 'Chrome 没有可用的页面 target');
      cdp = await CDP.connect(target.webSocketDebuggerUrl);
      cdp.on('Runtime.exceptionThrown', (params) => {
        exceptions.push(
          params.exceptionDetails?.exception?.description ||
            params.exceptionDetails?.text ||
            'exception'
        );
      });
      cdp.on('Runtime.consoleAPICalled', (params) => {
        if (params.type !== 'error') return;
        consoleErrors.push(
          (params.args || []).map((arg) => arg.value ?? arg.description ?? arg.type).join(' ')
        );
      });
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');

      const setup = await fetch(`${base}/api/auth/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'uiversionstest', password: 'ui-versions-password-123' }),
      });
      assert.equal(setup.status, 201, `初始化管理员失败：${setup.status} ${await setup.text()}`);
      await navigate(`${base}/deck/`, "document.querySelector('#login-form')");
      const login = await pageFetch('/deck/api/auth/login', {
        method: 'POST',
        body: { username: 'uiversionstest', password: 'ui-versions-password-123' },
      });
      assert.equal(login.status, 200, `登录失败：${login.status} ${login.text}`);

      const createdA = await pageFetch('/deck/api/resources', {
        method: 'POST',
        body: {
          kind: 'raw',
          name: 'UI 运行时 A',
          slug: `ui-runtime-a-${Date.now()}`,
          content: 'alpha\nbeta\n',
        },
      });
      assert.equal(createdA.status, 201, `创建资源 A 失败：${createdA.status} ${createdA.text}`);
      const resourceA = createdA.data.resource;
      const updatedA = await pageFetch(`/deck/api/resources/${resourceA.id}`, {
        method: 'PUT',
        body: { content: 'alpha\nbeta\ngamma\n', revision: resourceA.revision },
      });
      assert.equal(updatedA.status, 200, `更新资源 A 失败：${updatedA.status} ${updatedA.text}`);

      await navigate(
        `${base}/deck/?t=${Date.now()}#/r/${resourceA.id}`,
        "document.querySelector('#code') && document.querySelector('#code').value.includes('gamma') && document.querySelector('#version-history-btn')"
      );

      /* N1：打开历史 → 列表渲染 */
      await evalJs("document.querySelector('#version-history-btn').click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay [data-version-list] li.version-row').length >= 2",
        { label: '版本列表渲染' }
      );
      const listState = await evalJs(`(() => {
        const list = document.querySelector('.modal-overlay [data-version-list]');
        const stateEl = document.querySelector('.modal-overlay [data-list-state]');
        return {
          rows: list ? list.querySelectorAll('li.version-row').length : 0,
          text: list ? list.innerText : '',
          stateHidden: stateEl ? stateEl.hidden : null,
          error: stateEl && !stateEl.hidden ? stateEl.innerText : '',
          modals: document.querySelectorAll('.modal-overlay').length
        };
      })()`);
      assert.equal(listState.modals, 1, `应只有一个版本历史弹窗，实际 ${listState.modals}`);
      assert.ok(listState.text.includes('#2'), `列表缺少 #2：${listState.text}`);
      assert.ok(listState.text.includes('#1'), `列表缺少 #1：${listState.text}`);
      assert.equal(listState.stateHidden, true, `列表不应停在加载/错误态：${listState.error}`);

      /* N2：脏编辑器 → 恢复确认 → 点击恢复 → 409 → 刷新 */
      await evalJs(`(() => {
        const textarea = document.querySelector('#code');
        textarea.value += 'LOCAL-DIRTY';
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        return true;
      })()`);
      const bumped = await pageFetch(`/deck/api/resources/${resourceA.id}`, {
        method: 'PUT',
        body: { content: 'omega-server\n', revision: 2 },
      });
      assert.equal(bumped.status, 200, `制造并发修改失败：${bumped.status} ${bumped.text}`);

      await evalJs(`(() => {
        const buttons = Array.from(document.querySelectorAll('.modal-overlay [data-restore]')).filter(
          (button) => !button.disabled
        );
        if (!buttons.length) return false;
        buttons[buttons.length - 1].click();
        return true;
      })()`);
      await waitFor("document.querySelector('.modal-overlay [data-action=\"restore\"]')", {
        label: '恢复确认弹窗',
      });
      await evalJs("document.querySelector('.modal-overlay [data-action=\"restore\"]').click(); true");
      await waitFor("document.querySelector('.modal-overlay [data-action=\"refresh-conflict\"]')", {
        label: '409 刷新按钮',
      });
      const conflictText = await evalJs(
        "document.querySelector('.modal-overlay .version-restore-error').innerText"
      );
      assert.ok(
        conflictText.includes('资源已在其他地方被修改'),
        `409 文案不符合预期：${conflictText}`
      );

      await evalJs(
        "document.querySelector('.modal-overlay [data-action=\"refresh-conflict\"]').click(); true"
      );
      await waitFor("document.body.innerText.includes('刷新会丢弃未保存修改')", {
        label: '脏编辑器刷新确认框',
      });
      await evalJs("document.querySelector('.modal-overlay [data-confirm]').click(); true");
      await waitFor(
        "document.querySelector('#code') && document.querySelector('#code').value === 'omega-server\\n'",
        { label: '刷新后编辑器回填服务器内容' }
      );
      await waitFor("document.body.innerText.includes('已刷新，请重新确认恢复')", {
        label: '刷新成功提示',
      });
      await waitFor(
        "document.querySelector('.modal-overlay [data-version-list]') && document.querySelector('.modal-overlay [data-version-list]').innerText.includes('#3')",
        { label: '409 刷新后版本列表重新加载' }
      );

      /* N3：路由切换关闭版本弹窗（含嵌套恢复确认），不叠加 */
      await evalJs(`(() => {
        const buttons = Array.from(document.querySelectorAll('.modal-overlay [data-restore]')).filter(
          (button) => !button.disabled
        );
        if (!buttons.length) return false;
        buttons[buttons.length - 1].click();
        return true;
      })()`);
      await waitFor("document.querySelector('.modal-overlay [data-action=\"restore\"]')", {
        label: '切换路由前的恢复确认弹窗',
      });
      await waitFor("document.querySelectorAll('.modal-overlay').length === 2", {
        label: '版本历史与恢复确认同时存在',
      });
      const createdB = await pageFetch('/deck/api/resources', {
        method: 'POST',
        body: {
          kind: 'raw',
          name: 'UI 运行时 B',
          slug: `ui-runtime-b-${Date.now()}`,
          content: 'bravo-one\n',
        },
      });
      assert.equal(createdB.status, 201, `创建资源 B 失败：${createdB.status} ${createdB.text}`);
      const resourceB = createdB.data.resource;
      await evalJs(`location.hash = '#/r/${resourceB.id}'; true`);
      await waitFor(
        "document.querySelector('#code') && document.querySelector('#code').value.includes('bravo-one')",
        { label: '切换到资源 B 编辑器' }
      );
      await waitFor("document.querySelectorAll('.modal-overlay').length === 0", {
        label: '路由切换后关闭版本弹窗',
      });
      await evalJs("document.querySelector('#version-history-btn').click(); true");
      await waitFor(
        "document.querySelectorAll('.modal-overlay [data-version-list] li.version-row').length >= 1",
        { label: '资源 B 版本列表' }
      );
      const afterRoute = await evalJs(`(() => {
        const overlays = Array.from(document.querySelectorAll('.modal-overlay'));
        const list = document.querySelector('.modal-overlay [data-version-list]');
        return {
          modals: overlays.length,
          text: list ? list.innerText : '',
          title: overlays[0] ? overlays[0].querySelector('h2')?.textContent : ''
        };
      })()`);
      assert.equal(afterRoute.modals, 1, `路由切换后只应有一个弹窗，实际 ${afterRoute.modals}`);
      assert.equal(afterRoute.title, '版本历史');
      assert.ok(afterRoute.text.includes('#1'), `资源 B 列表缺少 #1：${afterRoute.text}`);

      assert.deepEqual(consoleErrors, [], `console error：${consoleErrors.join(' | ')}`);
      assert.deepEqual(exceptions, [], `未捕获异常：${exceptions.join(' | ')}`);
      t.diagnostic(`浏览器运行时冒烟通过：列表 ${listState.rows} 行，409 刷新与路由清理正常`);
    } finally {
      if (cdp) cdp.close();
      if (chrome) {
        try {
          process.kill(-chrome.pid, 'SIGKILL');
        } catch {
          try {
            chrome.kill('SIGKILL');
          } catch {
            /* ignore */
          }
        }
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 3000);
          chrome.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      if (server) {
        server.kill('SIGTERM');
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 5000);
          server.once('exit', () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      fs.rmSync(uiDataDir, { recursive: true, force: true });
      fs.rmSync(profileDir, { recursive: true, force: true });
    }
  }
);

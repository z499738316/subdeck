import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * 聚合/订阅访问令牌格式（AC-04/05）：
 * - 后端自动生成入口（profile/ai 归一化、publish-conversion、token-plan）统一为
 *   `sk-` + 48 位 base62（总长 51）；已有值/显式提交的旧值逐字节保留；
 * - 旧 base64url（含 -/_）与自定义 `sk-` Token 仍可公开访问，错误值 404，
 *   5 位仍按原文案 400（不新增格式强校验）；
 * - `randomToken` 不被改动（session/家庭状态页/运行 ID 共用）。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aggregate-token-format-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';
process.env.SUB_DECK_MCP_SCHEDULER = '0';

const { db, insertResource } = await import('../src/db.js');
const { normalizeAggregateInput } = await import('../src/aggregates.js');
const { randomToken } = await import('../src/infra/crypto.js');
const { PUBLISH_CONVERSION_MARKER, runPublishConversionMigration } =
  await import('../src/db/migrations/publish-conversion.js');
const { applyTokenUpdates, buildTokenInventory, planTokens, validateCreatedTokens } =
  await import('../scripts/lib/token-plan.js');
const { startSyntheticInstance } = await import('./helpers/p2cd-instance.js');

const TOKEN_PATTERN = /^sk-[A-Za-z0-9]{48}$/;
const BASE64URL_24_BYTES = /^[A-Za-z0-9_-]{32}$/;
const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/;
const LEGACY_AGGREGATE_TOKEN = 'legacy-token_With-url-Safe-123';
const LEGACY_AI_TOKEN = 'old-ai-embedding-token';

function stamp() {
  return new Date().toISOString();
}

function insertAiResource({ slug, name, token, model }) {
  const at = stamp();
  const result = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, rule_type, behavior, format, interval, description, content,
         access_token, enabled, revision, created_at, updated_at,
         ai_model, ai_models, ai_model_type, ai_key)
       VALUES (?, ?, 'ai_model', '', 'classical', 'text', 86400, '', '', ?, 1, 1, ?, ?, ?, '[]', 'chat', '')`,
    )
    .run(slug, name, token, at, at, model);
  return Number(result.lastInsertRowid);
}

function insertAggregateRow({ slug, name, kind, token }) {
  const at = stamp();
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, rule_ids, rule_policies, options, config,
         access_token, enabled, hidden, revision, created_at, updated_at)
       VALUES (?, ?, ?, '', '[]', '{}', '{}', '{}', ?, 1, 0, 1, ?, ?)`,
    )
    .run(slug, name, kind, token, at, at);
  return Number(result.lastInsertRowid);
}

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

async function createFileAggregate(instance, resourceId, accessToken) {
  return instance.request('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: `格式公开聚合 ${accessToken.length}`,
      kind: 'file',
      config: { format: 'raw', resourceIds: [resourceId] },
      accessToken,
    },
  });
}

function publicGet(instance, publicPath, token) {
  return instance.request(`${publicPath}?token=${encodeURIComponent(token)}`, { auth: false });
}

/* --------------------------- randomToken 隔离回归 --------------------------- */

test('randomToken 未被改动：24 字节仍为 32 位 base64url、32 字节为 43 位', () => {
  const small = randomToken(24);
  const large = randomToken(32);
  assert.equal(small.length, 32);
  assert.match(small, BASE64URL_24_BYTES);
  assert.equal(small.includes('='), false);
  assert.equal(large.length, 43);
  assert.match(large, BASE64URL_32_BYTES);
  assert.equal(large.includes('='), false);
  assert.notEqual(randomToken(24), randomToken(24));
});

/* ------------------------- publish-conversion 迁移路径 ------------------------- */

test('publish-conversion：无 token 的 AI 聚合生成新格式，既有 token 逐字节保留', () => {
  const freshId = insertAiResource({
    slug: 'token-format-ai-new',
    name: '格式迁移-新生成',
    token: null,
    model: 'legacy-chat-model',
  });
  const keptId = insertAiResource({
    slug: 'token-format-ai-kept',
    name: '格式迁移-既有值',
    token: LEGACY_AI_TOKEN,
    model: 'legacy-embed-model',
  });
  db.prepare('DELETE FROM settings WHERE key = ?').run(PUBLISH_CONVERSION_MARKER);

  const result = runPublishConversionMigration({});
  assert.equal(result.failed, 0, '迁移不得失败');

  const byResource = (resourceId) => {
    for (const row of db
      .prepare("SELECT config, access_token FROM aggregates WHERE kind = 'ai'")
      .all()) {
      const config = JSON.parse(row.config || '{}');
      if ((config.targets || []).some((target) => Number(target.resourceId) === resourceId)) {
        return row.access_token;
      }
    }
    return undefined;
  };
  const generatedToken = byResource(freshId);
  assert.match(generatedToken, TOKEN_PATTERN, '空值 AI 聚合必须补新格式 token');
  assert.equal(generatedToken.length, 51);
  assert.equal(byResource(keptId), LEGACY_AI_TOKEN, '既有旧 token 必须逐字节保留');
});

/* ----------------------------- token-plan 脚本 ----------------------------- */

test('token-plan：空值生成新格式并通过校验，既有值跳过且不改写', () => {
  const emptyAi = insertAggregateRow({
    slug: 'token-format-plan-ai',
    name: '脚本补 token AI',
    kind: 'ai',
    token: null,
  });
  const emptyProfile = insertAggregateRow({
    slug: 'token-format-plan-profile',
    name: '脚本补 token profile',
    kind: 'profile',
    token: '',
  });
  const kept = insertAggregateRow({
    slug: 'token-format-plan-kept',
    name: '脚本保留既有 token',
    kind: 'ai',
    token: LEGACY_AGGREGATE_TOKEN,
  });

  const plan = planTokens(db, { generate: true });
  const entryOf = (id) => plan.entries.find((entry) => entry.id === id);
  for (const id of [emptyAi, emptyProfile]) {
    const entry = entryOf(id);
    assert.equal(entry.action, 'created');
    assert.match(entry.token, TOKEN_PATTERN);
    assert.equal(entry.length, 51);
    assert.equal(entry.mask, `${entry.token.slice(0, 4)}…${entry.token.slice(-4)}`);
  }
  assert.equal(entryOf(kept).action, 'skipped_existing');
  assert.equal(Object.hasOwn(entryOf(kept), 'token'), false);

  assert.equal(applyTokenUpdates(db, plan.entries), 2);
  validateCreatedTokens(db, plan.entries);
  for (const id of [emptyAi, emptyProfile]) {
    const token = db
      .prepare('SELECT access_token FROM aggregates WHERE id = ?')
      .get(id).access_token;
    assert.match(token, TOKEN_PATTERN);
  }
  assert.equal(
    db.prepare('SELECT access_token FROM aggregates WHERE id = ?').get(kept).access_token,
    LEGACY_AGGREGATE_TOKEN,
  );

  const inventory = buildTokenInventory({
    mode: 'apply',
    database: 'copy',
    entries: plan.entries,
    generatedAt: stamp(),
  });
  assert.equal(inventory.summary.created, 2);
  assert.ok(inventory.summary.skipped_existing >= 1, '既有 Token 必须计入 skipped_existing');
  for (const entry of inventory.entries.filter((item) => item.action === 'created')) {
    assert.match(entry.token, TOKEN_PATTERN);
    assert.equal(entry.length, 51);
  }
});

/* --------------------------- profile / ai 归一化 --------------------------- */

test('profile 归一化：空值生成新格式并保留 warning；existing/显式旧值原样保留', () => {
  const created = normalizeAggregateInput({
    name: '格式 profile',
    slug: 'tf-profile',
    kind: 'profile',
    config: {},
  });
  assert.deepEqual(created.errors, []);
  assert.match(created.value.accessToken, TOKEN_PATTERN);
  assert.equal(created.value.accessToken.length, 51);
  assert.ok(created.warnings.includes('整包配置必须启用访问密钥，已自动生成'));

  const existing = { ...created.value, accessToken: LEGACY_AGGREGATE_TOKEN };
  const updated = normalizeAggregateInput({ name: '格式 profile 改' }, existing);
  assert.deepEqual(updated.errors, []);
  assert.equal(updated.value.accessToken, LEGACY_AGGREGATE_TOKEN);
  assert.equal(updated.warnings.includes('整包配置必须启用访问密钥，已自动生成'), false);

  const explicit = normalizeAggregateInput({
    name: '格式 profile 显式',
    slug: 'tf-profile-explicit',
    kind: 'profile',
    config: {},
    accessToken: 'explicit-_old_token',
  });
  assert.equal(explicit.value.accessToken, 'explicit-_old_token');
});

test('AI 归一化：空值生成新格式并保留 warning；existing/显式旧值原样保留', () => {
  const model = insertResource({
    slug: 'token-format-ai-model',
    name: '格式 AI 模型',
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    aiKeyCipher: 'v1.x',
    ai: {
      protocol: 'anthropic',
      endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      baseUrl: 'https://api.example.test',
      model: 'claude-sonnet-4-5',
      auth: 'x-api-key',
      allowPrivate: false,
      modelType: 'chat',
    },
  });

  const created = normalizeAggregateInput({
    name: '格式 AI',
    slug: 'tf-ai',
    kind: 'ai',
    config: { modelIds: [model.id] },
  });
  assert.deepEqual(created.errors, []);
  assert.match(created.value.accessToken, TOKEN_PATTERN);
  assert.equal(created.value.accessToken.length, 51);
  assert.ok(created.warnings.includes('AI 聚合必须启用访问密钥，已自动生成'));

  const existing = { ...created.value, accessToken: LEGACY_AI_TOKEN };
  const updated = normalizeAggregateInput({ name: '格式 AI 改' }, existing);
  assert.deepEqual(updated.errors, []);
  assert.equal(updated.value.accessToken, LEGACY_AI_TOKEN);
  assert.equal(updated.warnings.includes('AI 聚合必须启用访问密钥，已自动生成'), false);

  const explicit = normalizeAggregateInput({
    name: '格式 AI 显式',
    slug: 'tf-ai-explicit',
    kind: 'ai',
    config: { modelIds: [model.id] },
    accessToken: 'explicit-_old_token',
  });
  assert.equal(explicit.value.accessToken, 'explicit-_old_token');
});

/* ------------------------- 公开访问：新旧 token 都可用 ------------------------- */

test('公开访问：旧 base64url 与自定义 sk- token 均 200，错误值 404，5 位仍原文案 400', async () => {
  const instance = await startSyntheticInstance({ preload: false });
  try {
    await instance.login();
    const resource = await instance.request('/api/v1/resources', {
      method: 'POST',
      body: { name: '格式公开 raw', kind: 'raw', content: 'token-format-body' },
    });
    assert.equal(resource.status, 201, 'raw 资源应创建成功');
    const resourceId = resource.body.data.resource.id;

    const legacy = await createFileAggregate(instance, resourceId, LEGACY_AGGREGATE_TOKEN);
    assert.equal(legacy.status, 201, '旧 base64url 形状 token 应可保存');
    assert.equal(legacy.body.data.aggregate.hasAccessToken, true);
    const legacyPath = legacy.body.data.aggregate.publicPath;
    const legacyOk = await publicGet(instance, legacyPath, LEGACY_AGGREGATE_TOKEN);
    assert.equal(legacyOk.status, 200, '旧 token 公开访问应 200');
    assert.equal(legacyOk.text, 'token-format-body');
    const legacyHeader = await instance.request(legacyPath, {
      auth: false,
      headers: { 'x-access-token': LEGACY_AGGREGATE_TOKEN },
    });
    assert.equal(legacyHeader.status, 200, '旧 token X-Access-Token 应 200');
    assert.equal((await publicGet(instance, legacyPath, 'wrong')).status, 404, '错误 token 仍 404');

    const customSk = 'sk-customValue_With-dash123';
    const custom = await createFileAggregate(instance, resourceId, customSk);
    assert.equal(custom.status, 201, '自定义 sk- token 不得被格式强校验拒绝');
    assert.equal(custom.body.data.aggregate.hasAccessToken, true);
    assert.equal(
      (await publicGet(instance, custom.body.data.aggregate.publicPath, customSk)).status,
      200,
      '自定义 sk- token 应 200',
    );

    const readBack = await instance.request(`/api/v1/aggregates/${legacy.body.data.aggregate.id}`);
    assert.equal(readBack.status, 200);
    assert.equal(readBack.body.data.hasAccessToken, true, '旧值不得被改写');
    const stored = instance.query.get('SELECT access_token FROM aggregates WHERE id = ?', [
      legacy.body.data.aggregate.id,
    ]);
    assert.equal(stored.access_token, LEGACY_AGGREGATE_TOKEN, 'DB 旧值逐字节保留');

    const short = await createFileAggregate(instance, resourceId, '12345');
    assert.equal(short.status, 422, '5 位 token 必须 422');
    assert.match(
      JSON.stringify(short.body?.error?.fieldErrors || []),
      /body\.accessToken|格式不正确/,
      '短 token 走条带校验',
    );
  } finally {
    await instance.dispose();
  }
});

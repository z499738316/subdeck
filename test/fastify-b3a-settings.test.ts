/*
 * B3a-AC-02：settings 读取/更新白名单、严格类型、原子性、密钥掩码/密文、
 * 并发 last-write-wins 与审计。直接查询 3.0 临时库验证落库。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3a, createB3aApp, inject, setupAdmin } from './helpers/b3a-app.ts';
import { createSettingsService } from '../src/modules/settings/core/service.js';
import type { PlatformDatabase } from '../src/types/db.js';

const SENTINEL = 'sk-b3a-settings-sentinel-1234567890';

/** 通用更新的非法字段用例表（路径 → 期望 fieldErrors）。 */
function invalidFieldCases(): Array<[Record<string, unknown>, string]> {
  return [
    [{ unknownField: 1 }, 'body.unknownField'],
    [{ checkAutoEnabled: true }, 'body.checkAutoEnabled'],
    [{ aiThinkingOverride: 'sometimes' }, 'body.aiThinkingOverride'],
    [{ aiThinkingMode: 'auto' }, 'body.aiThinkingMode'],
    [{ intervalHours: 7 }, 'body.intervalHours'],
    [{ flowThreshold: 96 }, 'body.flowThreshold'],
    [{ flowThreshold: 50.5 }, 'body.flowThreshold'],
    [{ expireDays: 31 }, 'body.expireDays'],
    [{ notificationDedupeMinutes: 0 }, 'body.notificationDedupeMinutes'],
    [{ aggregateExpiryReminderDays: 0 }, 'body.aggregateExpiryReminderDays'],
    [{ aggregateExpiryReminderDays: 61 }, 'body.aggregateExpiryReminderDays'],
    [{ aggregateExpiryReminderDays: 7.5 }, 'body.aggregateExpiryReminderDays'],
    [{ aggregateExpiryReminderDays: '7' }, 'body.aggregateExpiryReminderDays'],
    [{ bookSourceCheckIntervalHours: 48 }, 'body.bookSourceCheckIntervalHours'],
    [{ versionRetentionCount: 9 }, 'body.versionRetentionCount'],
    [{ versionRetentionCount: 201 }, 'body.versionRetentionCount'],
    [{ versionRetentionDays: 29 }, 'body.versionRetentionDays'],
    [{ logRetentionDays: '6' }, 'body.logRetentionDays'],
    [{ logRetentionDays: '366' }, 'body.logRetentionDays'],
    [{ logRetentionDays: 30 }, 'body.logRetentionDays'],
    [{ intervalHours: '12' }, 'body.intervalHours'],
    [{ autoEnabled: 1 }, 'body.autoEnabled'],
    [{ autoEnabled: 'yes' }, 'body.autoEnabled'],
    [{ aiApiKey: null }, 'body.aiApiKey'],
  ];
}

/** 通用更新落库断言（抽自 PUT 映射用例满足函数行数上限）。 */
function assertGeneralFieldsPersisted(db: PlatformDatabase, updated: Record<string, unknown>) {
  assert.equal(setting(db, 'icp_number'), 'TEST-ICP-1');
  assert.equal(setting(db, 'subscription_check_auto'), '0');
  assert.equal(setting(db, 'subscription_check_interval_hours'), '12');
  assert.equal(setting(db, 'subscription_check_flow_threshold'), '75');
  assert.equal(setting(db, 'subscription_check_expire_days'), '10');
  assert.equal(setting(db, 'book_source_check_interval_hours'), '72');
  assert.equal(setting(db, 'aggregate_expiry_reminder_days'), '14');
  assert.equal(updated.aggregateExpiryReminderDays, 14);
  assert.equal(setting(db, 'version_retention_count'), '20');
}

/** 批次 5（T24-03）：带旧三键的通用更新 422「不支持的字段」。 */
async function assertThreeKeysRejected(
  request: (
    method: string,
    url: string,
    body?: unknown,
  ) => Promise<{
    statusCode: number;
    payload: string;
    headers: Record<string, string | string[] | undefined>;
  }>,
) {
  for (const key of ['aiBaseUrl', 'aiModel', 'aiApiKey']) {
    const rejected = await request('PUT', '/api/v1/settings', { [key]: 'x' });
    assert.equal(rejected.statusCode, 422, `${key} → ${rejected.payload}`);
    const error = JSON.parse(rejected.payload).error;
    assert.ok(
      error.fieldErrors.some((entry: { path: string }) => entry.path === `body.${key}`),
      `${key} 缺 fieldErrors：${rejected.payload}`,
    );
  }
}

function setting(db: PlatformDatabase, key: string): string {
  return db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value as string;
}

test('GET 默认值/PublicBaseView；PUT 新字段名映射与掩码', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const before = await request('GET', '/api/v1/settings');
  assert.equal(before.statusCode, 200);
  assert.equal(before.headers['cache-control'], 'no-store');
  assert.ok(before.headers['x-request-id']);
  const body = JSON.parse(before.payload).data;
  assert.equal(body.settings.autoEnabled, true);
  assert.equal(body.settings.intervalHours, 6);
  assert.equal(body.settings.flowThreshold, 80);
  assert.equal(body.settings.expireDays, 7);
  assert.equal(body.settings.versionRetentionCount, 50);
  assert.equal(body.settings.versionRetentionDays, 180);
  // 批次 5：通用设置视图不再含三键四字段（aiBaseUrl/aiModel/aiApiKeySet/aiApiKeyMask）。
  assert.equal('aiBaseUrl' in body.settings, false);
  assert.equal('aiModel' in body.settings, false);
  assert.equal('aiApiKeySet' in body.settings, false);
  assert.equal('aiApiKeyMask' in body.settings, false);
  assert.ok(['request', 'relative'].includes(body.publicBase.urlSource));
});

test('PUT 新字段名映射（批次 5：三键经工作台配置端点，通用更新不再接受）', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  const update = await request('PUT', '/api/v1/settings', {
    icpNumber: '  TEST-ICP-1  ',
    policeNumber: 'TEST-POLICE-1',
    aiThinkingOverride: 'always',
    aiThinkingMode: 'passthrough',
    aiThinkingMinMaxTokens: '2048',
    logRetentionDays: '30',
    autoEnabled: false,
    intervalHours: 12,
    flowThreshold: 75,
    expireDays: 10,
    notificationDedupeMinutes: 20,
    aggregateExpiryReminderDays: 14,
    bookSourceCheckAutoEnabled: true,
    bookSourceCheckIntervalHours: 72,
    aiBudgetEnforcement: false,
    versionRetentionCount: 20,
    versionRetentionDays: 40,
  });
  assert.equal(update.statusCode, 200, update.payload);
  assertGeneralFieldsPersisted(db, JSON.parse(update.payload).data.settings);

  await assertThreeKeysRejected(request);

  // 工作台配置端点接续三键写入（专用内部方法）。
  const configSave = await request('PUT', '/api/v1/ai-workbench/config', {
    aiBaseUrl: 'https://ai.example.test/v1',
    aiModel: 'b3a-model',
    apiKey: SENTINEL,
  });
  assert.equal(configSave.statusCode, 200, configSave.payload);
  assert.equal(setting(db, 'ai_base_url'), 'https://ai.example.test/v1');
  assert.equal(setting(db, 'ai_model'), 'b3a-model');
  const cipher = setting(db, 'ai_api_key');
  assert.match(cipher, /^v1\./);
  assert.ok(!cipher.includes(SENTINEL));
  assert.ok(!configSave.payload.includes(SENTINEL), '响应不得含明文 key');

  const configView = JSON.parse((await request('GET', '/api/v1/ai-workbench/config')).payload).data;
  assert.equal(configView.aiModel, 'b3a-model');
  assert.equal(configView.aiApiKeySet, true);
  assert.ok(configView.aiApiKeyMask);

  const cleared = await request('PUT', '/api/v1/ai-workbench/config', {
    clearKey: true,
    confirmClear: true,
  });
  assert.equal(cleared.statusCode, 200);
  assert.equal(JSON.parse(cleared.payload).data.aiApiKeySet, false);
  assert.equal(setting(db, 'ai_api_key'), '');
});

test('非法字段整单 422、不落任何字段；旧三键/未知字段/严格类型', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  await request('PUT', '/api/v1/settings', { icpNumber: 'KEEP-1', logRetentionDays: '90' });

  const atomic = await request('PUT', '/api/v1/settings', {
    publicBaseUrl: 'https://bad.example.test/?q=1',
  });
  assert.equal(atomic.statusCode, 422);
  assert.equal(JSON.parse(atomic.payload).error.code, 'validation_failed');
  assert.equal(setting(db, 'icp_number'), 'KEEP-1');
  assert.equal(setting(db, 'public_base_url'), undefined);

  const cases = invalidFieldCases();
  for (const [payload, path] of cases) {
    const res = await request('PUT', '/api/v1/settings', { ...payload });
    assert.equal(res.statusCode, 422, `${JSON.stringify(payload)} -> ${res.payload}`);
    const error = JSON.parse(res.payload).error;
    assert.equal(error.code, 'validation_failed');
    assert.ok(
      error.fieldErrors.some((entry: { path: string }) => entry.path === path),
      `${JSON.stringify(payload)} 缺少 ${path}：${res.payload}`,
    );
    assert.equal(setting(db, 'icp_number'), 'KEEP-1', '非法请求不得落任何字段');
  }

  // 批次 5（T24-03）：三键在通用更新最深层关闭——「不支持的字段」且整单不落。
  for (const key of ['aiBaseUrl', 'aiModel', 'aiApiKey']) {
    const res = await request('PUT', '/api/v1/settings', {
      icpNumber: 'SHOULD-NOT-WRITE',
      [key]: 'x',
    });
    assert.equal(res.statusCode, 422, `${key} → ${res.payload}`);
    assert.equal(setting(db, 'icp_number'), 'KEEP-1', `${key} 整单不落`);
  }

  const empty = await request('PUT', '/api/v1/settings', {});
  assert.equal(empty.statusCode, 200);
});

test('aiBaseUrl 非法 scheme/userinfo/端口/空白：工作台配置端点 422 且不落字段', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  await request('PUT', '/api/v1/ai-workbench/config', {
    aiModel: 'old-model',
    apiKey: 'sk-old-key-000000000000',
  });

  // 配置端点校验语义（批次 4 定型）：只放行 http(s)、禁 userinfo/查询参数/锚点；
  // 旧通用更新的端口/空白细分校验随白名单移除，不再适用。
  for (const aiBaseUrl of [
    'ftp://ai.example.test/v1',
    'file:///tmp/model.bin',
    'http://user:pass@ai.example.test/v1',
    'https://ai.example.test/v1?q=1',
    'https://ai.example.test/v1#anchor',
    'not-a-url',
    '',
  ]) {
    const res = await request('PUT', '/api/v1/ai-workbench/config', {
      aiBaseUrl,
      aiModel: 'keeper',
      apiKey: 'sk-new-key-000000000000',
    });
    assert.equal(res.statusCode, 422, `${aiBaseUrl} -> ${res.payload}`);
    assert.equal(setting(db, 'ai_model'), 'old-model');
    assert.equal(setting(db, 'ai_base_url'), undefined);
  }
});

test('并发 10 次 last-write-wins，10 条审计且 requestId 对齐', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = (payload: Record<string, unknown>) =>
    inject(app, cookie)('PUT', '/api/v1/settings', payload);

  const values = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19];
  const responses = await Promise.all(
    values.map((days) => request({ logRetentionDays: String(days), icpNumber: `ICP-${days}` })),
  );
  for (const res of responses) assert.equal(res.statusCode, 200, res.payload);

  const storedDays = Number(setting(db, 'log_retention_days'));
  assert.ok(values.includes(storedDays));
  assert.equal(setting(db, 'icp_number'), `ICP-${storedDays}`);

  const rows = db
    .prepare("SELECT request_id, detail FROM audit_logs WHERE action = 'settings.update'")
    .all();
  assert.equal(rows.length, 10);
  const responseIds = new Set(responses.map((res) => res.headers['x-request-id']));
  assert.deepEqual(new Set(rows.map((row) => row.request_id)), responseIds);
  for (const row of rows) assert.ok(!String(row.detail).includes('sk-'));
});

test('保留策略变更异步触发一次注入回调', async (t) => {
  let calls = 0;
  const context = await createB3aApp({
    onRetentionChange: () => {
      calls += 1;
    },
  });
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  const res = await request('PUT', '/api/v1/settings', { versionRetentionDays: 60 });
  assert.equal(res.statusCode, 200);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
});

test('aiBaseUrl：保留回环（内网 AI 上游），http(s)/无 userinfo/端口/空白校验（工作台配置端点）', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  for (const aiBaseUrl of [
    'http://127.0.0.1:11434/v1',
    'http://localhost:8080/v1',
    'https://ai.example.test/v1',
  ]) {
    // 改地址须重填密钥（批次 4 T23-01）：每次地址变更都随附 apiKey。
    const res = await request('PUT', '/api/v1/ai-workbench/config', {
      aiBaseUrl,
      aiModel: 'keeper',
      apiKey: 'sk-keeper-key-000000000000',
    });
    assert.equal(res.statusCode, 200, `${aiBaseUrl} -> ${res.payload}`);
  }
});

test('secret.key 缺失：配置端点带 apiKey 500 且整单不落任何字段', async (t) => {
  const context = await createB3aApp({ withSecretKey: false });
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  const sentinel = 'sk-b3a-no-key-sentinel-1234567890';

  const failed = await request('PUT', '/api/v1/ai-workbench/config', {
    aiModel: 'should-not-write',
    apiKey: sentinel,
  });
  assert.equal(failed.statusCode, 500, failed.payload);
  const error = JSON.parse(failed.payload).error;
  assert.equal(error.code, 'internal_error');
  assert.ok(!failed.payload.includes(sentinel));
  assert.equal(setting(db, 'ai_model'), undefined, '预加密失败前不得写入任何字段');
  assert.equal(setting(db, 'ai_api_key'), undefined);

  const noSecret = await request('PUT', '/api/v1/settings', { icpNumber: 'OK-1' });
  assert.equal(noSecret.statusCode, 200);
  const config = await request('PUT', '/api/v1/ai-workbench/config', { aiModel: 'ok-without-key' });
  assert.equal(config.statusCode, 200);
  assert.equal(setting(db, 'ai_model'), 'ok-without-key');
  const clear = await request('PUT', '/api/v1/ai-workbench/config', {
    clearKey: true,
    confirmClear: true,
  });
  assert.equal(clear.statusCode, 200);
  const view = await request('GET', '/api/v1/ai-workbench/config');
  assert.equal(JSON.parse(view.payload).data.aiApiKeySet, false);
});

test('settings.update 审计 fields 覆盖新字段名/aiBudgetEnforcement；配置端点审计记 aiApiKey 且不含密钥明文', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const res = await request('PUT', '/api/v1/settings', {
    autoEnabled: false,
    intervalHours: 24,
    flowThreshold: 90,
    expireDays: 3,
    aiBudgetEnforcement: false,
    logRetentionDays: '30',
  });
  assert.equal(res.statusCode, 200, res.payload);
  const row = db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'settings.update' ORDER BY id DESC LIMIT 1",
    )
    .get() as { detail: string };
  const detail = JSON.parse(row.detail);
  for (const field of [
    'autoEnabled',
    'intervalHours',
    'flowThreshold',
    'expireDays',
    'aiBudgetEnforcement',
    'logRetentionDays',
  ]) {
    assert.ok(detail.fields.includes(field), `fields 缺少 ${field}：${row.detail}`);
  }
  assert.ok(
    detail.changes.some((entry: { field: string }) => entry.field === 'aiBudgetEnforcement'),
    'changes 缺少 aiBudgetEnforcement',
  );

  // 批次 5：三键审计由工作台配置端点写 ai.config.updated（地址掩码、密钥只记状态）。
  const config = await request('PUT', '/api/v1/ai-workbench/config', { apiKey: SENTINEL });
  assert.equal(config.statusCode, 200, config.payload);
  const configRow = db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'ai.config.updated' ORDER BY id DESC LIMIT 1",
    )
    .get() as { detail: string };
  assert.ok(configRow.detail.includes('aiApiKey'), '配置审计缺 aiApiKey 条目');
  assert.ok(!configRow.detail.includes(SENTINEL), '配置审计不得含密钥明文');
});

test('设置写入事务：中途失败回滚已写字段（不产生半写）', () => {
  const values = new Map([['icp_number', 'KEEP']]);
  let writes = 0;
  const service = createSettingsService({
    getSetting: (key: string, fallback = '') => values.get(key) ?? fallback,
    setSetting: (key, value) => {
      writes += 1;
      if (writes === 2) throw new Error('simulated write failure');
      values.set(key, String(value));
    },
    transaction: (fn) => {
      const snapshot = new Map(values);
      try {
        return fn();
      } catch (error) {
        values.clear();
        for (const [key, value] of snapshot) values.set(key, value);
        throw error;
      }
    },
    encryptSecret: (value) => `v1.fake.${value}`,
    decryptSecret: () => '',
    maskSecret: () => '',
    env: {},
  });
  assert.throws(
    () => service.update({ icpNumber: 'X', logRetentionDays: '30' }),
    /simulated write failure/,
  );
  // 事务回滚恢复快照：icp_number 保持初始值，后续字段未写。
  assert.equal(values.get('icp_number'), 'KEEP');
  assert.equal(values.has('log_retention_days'), false);
});

const RETENTION_DAY = 24 * 60 * 60 * 1000;

function isoNowMinus(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

function seedRetentionResource(db: PlatformDatabase, id: number, slug: string, content: string) {
  const createdAt = isoNowMinus(10 * RETENTION_DAY);
  const updatedAt = isoNowMinus(RETENTION_DAY);
  db.prepare(
    `INSERT INTO resources (id, slug, name, kind, content, revision, created_at, updated_at)
     VALUES (?, ?, ?, 'raw', ?, ?, ?, ?)`,
  ).run(id, slug, `Retention ${slug}`, content, 3, createdAt, updatedAt);
  return { createdAt, updatedAt };
}

function seedRetentionAggregate(db: PlatformDatabase, id: number, slug: string) {
  const createdAt = isoNowMinus(10 * RETENTION_DAY);
  const updatedAt = isoNowMinus(RETENTION_DAY);
  db.prepare(
    `INSERT INTO aggregates
       (id, slug, name, collection, kind, config, access_token, created_at, updated_at)
     VALUES (?, ?, ?, 'rules', 'substore', '{}', ?, ?, ?)`,
  ).run(id, slug, `Retention ${slug}`, `token-${id}`, createdAt, updatedAt);
  return { createdAt, updatedAt };
}

function seedRetentionVersions(
  db: PlatformDatabase,
  table: string,
  idColumn: string,
  ownerId: number,
  count: number,
  ageMs = 0,
): void {
  const insert = db.prepare(
    `INSERT INTO ${table} (${idColumn}, version_no, created_at, source, content_hash)
     VALUES (?, ?, ?, 'manual', ?)`,
  );
  for (let versionNo = 1; versionNo <= count; versionNo += 1) {
    const minutesAgo = count - versionNo + 1;
    const createdAt = isoNowMinus(ageMs + minutesAgo * 60_000);
    insert.run(ownerId, versionNo, createdAt, `hash-${ownerId}-${versionNo}`);
  }
}

function countVersions(
  db: PlatformDatabase,
  table: string,
  idColumn: string,
  ownerId: number,
): number {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${idColumn} = ?`).get(ownerId);
  return Number(row?.n) || 0;
}

function versionNos(
  db: PlatformDatabase,
  table: string,
  idColumn: string,
  ownerId: number,
): number[] {
  return db
    .prepare(`SELECT version_no FROM ${table} WHERE ${idColumn} = ? ORDER BY version_no DESC`)
    .all(ownerId)
    .map((row: { version_no?: unknown }) => Number(row.version_no));
}

function seedRetentionTables(db: PlatformDatabase) {
  const resource = seedRetentionResource(db, 101, 'ret-res-a', 'keep-a\n');
  seedRetentionResource(db, 102, 'ret-res-single', 'keep-single\n');
  seedRetentionResource(db, 103, 'ret-res-old', 'keep-old\n');
  const aggregate = seedRetentionAggregate(db, 201, 'ret-agg-a');
  seedRetentionAggregate(db, 202, 'ret-agg-single');
  seedRetentionAggregate(db, 203, 'ret-agg-old');
  seedRetentionVersions(db, 'resource_versions', 'resource_id', 101, 12);
  seedRetentionVersions(db, 'aggregate_versions', 'aggregate_id', 201, 12);
  seedRetentionVersions(db, 'resource_versions', 'resource_id', 102, 1);
  seedRetentionVersions(db, 'aggregate_versions', 'aggregate_id', 202, 1);
  const oldAge = 60 * RETENTION_DAY;
  seedRetentionVersions(db, 'resource_versions', 'resource_id', 103, 3, oldAge);
  seedRetentionVersions(db, 'aggregate_versions', 'aggregate_id', 203, 3, oldAge);
  return { resource, aggregate };
}

function latestSettingsAudit(db: PlatformDatabase): {
  fields: string[];
  changes: Array<{ field: string; label?: string; from?: unknown; to?: unknown }>;
} {
  const row = db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'settings.update' ORDER BY id DESC LIMIT 1",
    )
    .get() as { detail: string };
  return JSON.parse(row.detail);
}

async function assertRetentionCountCleanup(
  db: PlatformDatabase,
  request: ReturnType<typeof inject>,
  resource: { updatedAt: string },
  aggregate: { updatedAt: string },
) {
  const countPut = await request('PUT', '/api/v1/settings', { versionRetentionCount: 10 });
  assert.equal(countPut.statusCode, 200, countPut.payload);
  const countData = JSON.parse(countPut.payload).data;
  assert.deepEqual(countData.retentionCleanup, { status: 'done', deleted: 4 });
  assert.equal(countVersions(db, 'resource_versions', 'resource_id', 101), 10);
  assert.equal(countVersions(db, 'aggregate_versions', 'aggregate_id', 201), 10);
  assert.deepEqual(
    versionNos(db, 'resource_versions', 'resource_id', 101),
    [12, 11, 10, 9, 8, 7, 6, 5, 4, 3],
  );
  assert.equal(countVersions(db, 'resource_versions', 'resource_id', 102), 1, '≤1 条不动');
  assert.equal(countVersions(db, 'aggregate_versions', 'aggregate_id', 202), 1, '≤1 条不动');
  assert.equal(countVersions(db, 'resource_versions', 'resource_id', 103), 3, '默认 180 天内保留');
  const resourceRow = db
    .prepare('SELECT content, revision, updated_at FROM resources WHERE id = 101')
    .get() as { content: string; revision: number; updated_at: string };
  assert.equal(resourceRow.content, 'keep-a\n');
  assert.equal(resourceRow.revision, 3);
  assert.equal(resourceRow.updated_at, resource.updatedAt);
  const aggregateRow = db
    .prepare('SELECT slug, config, access_token, updated_at FROM aggregates WHERE id = 201')
    .get() as { slug: string; config: string; access_token: string; updated_at: string };
  assert.equal(aggregateRow.slug, 'ret-agg-a');
  assert.equal(aggregateRow.config, '{}');
  assert.equal(aggregateRow.access_token, 'token-201');
  assert.equal(aggregateRow.updated_at, aggregate.updatedAt);
  const audit = latestSettingsAudit(db);
  assert.ok(audit.fields.includes('versionRetentionCount'));
  const change = audit.changes.find((entry) => entry.field === 'versionRetentionCount');
  assert.equal(change?.label, '版本保留数量');
  assert.equal(change?.from, 50);
  assert.equal(change?.to, 10);
}

async function assertRetentionDaysAndRetry(
  db: PlatformDatabase,
  request: ReturnType<typeof inject>,
) {
  const daysPut = await request('PUT', '/api/v1/settings', { versionRetentionDays: 30 });
  assert.equal(daysPut.statusCode, 200, daysPut.payload);
  assert.deepEqual(JSON.parse(daysPut.payload).data.retentionCleanup, {
    status: 'done',
    deleted: 4,
  });
  assert.deepEqual(versionNos(db, 'resource_versions', 'resource_id', 103), [3]);
  assert.deepEqual(versionNos(db, 'aggregate_versions', 'aggregate_id', 203), [3]);

  db.prepare(
    `INSERT INTO resource_versions (resource_id, version_no, created_at, source, content_hash)
     VALUES (101, 0, ?, 'manual', 'retry-hash')`,
  ).run(isoNowMinus(60_000));
  const retry = await request('PUT', '/api/v1/settings', { versionRetentionDays: 30 });
  assert.equal(retry.statusCode, 200, retry.payload);
  assert.deepEqual(JSON.parse(retry.payload).data.retentionCleanup, {
    status: 'done',
    deleted: 1,
  });
  assert.equal(countVersions(db, 'resource_versions', 'resource_id', 101), 10);

  const other = await request('PUT', '/api/v1/settings', { icpNumber: 'NO-CLEANUP' });
  assert.equal(other.statusCode, 200, other.payload);
  assert.equal(Object.hasOwn(JSON.parse(other.payload).data, 'retentionCleanup'), false);
}

test('B3 默认接线：保存保留策略立即清理两表、保留最新1条、内容与审计不变', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const seeded = seedRetentionTables(db);
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  await assertRetentionCountCleanup(db, request, seeded.resource, seeded.aggregate);
  await assertRetentionDaysAndRetry(db, request);
});

test('B3 清理失败：设置保存仍 200、响应 failed 固定文案且不泄漏内部错误', async (t) => {
  const context = await createB3aApp({
    runRetentionCleanup: () => {
      throw Object.assign(new Error('internal-secret-detail /tmp/private'), { code: 'E_SECRET' });
    },
  });
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  const res = await request('PUT', '/api/v1/settings', { versionRetentionCount: 10 });
  assert.equal(res.statusCode, 200, res.payload);
  const data = JSON.parse(res.payload).data;
  assert.equal(data.settings.versionRetentionCount, 10);
  assert.deepEqual(data.retentionCleanup, {
    status: 'failed',
    deleted: 0,
    error: '清理旧版本失败，请稍后重试',
  });
  assert.equal(res.payload.includes('internal-secret-detail'), false);
  assert.equal(res.payload.includes('E_SECRET'), false);
  assert.equal(setting(db, 'version_retention_count'), '10');
  const detail = db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'settings.update' ORDER BY id DESC LIMIT 1",
    )
    .get() as { detail: string };
  assert.equal(String(detail.detail).includes('internal-secret-detail'), false);
});

test('B3 SettingsService 清理失败与结果分支：脱敏 warn、不误报成功', () => {
  const warnings: Array<{ message: unknown; context: unknown }> = [];
  const values = new Map<string, string>([['version_retention_count', '50']]);
  const create = (runRetentionCleanup: () => unknown) =>
    createSettingsService({
      getSetting: (key: string, fallback = '') => values.get(key) ?? fallback,
      setSetting: (key, value) => {
        values.set(key, String(value));
      },
      encryptSecret: (value) => `v1.fake.${value}`,
      decryptSecret: () => '',
      maskSecret: () => '',
      env: {},
      runRetentionCleanup: runRetentionCleanup as () => { deleted?: number; error?: unknown },
      logger: { warn: (message, context) => warnings.push({ message, context }) },
    });

  const throwing = create(() => {
    throw Object.assign(new Error('private /tmp/secret'), { code: 'E_BOOM' });
  });
  const failed = throwing.update({ versionRetentionCount: 10 });
  assert.equal(values.get('version_retention_count'), '10');
  assert.deepEqual(failed.retentionCleanup, {
    status: 'failed',
    deleted: 0,
    error: '清理旧版本失败，请稍后重试',
  });
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].message, '版本保留清理失败');
  assert.deepEqual(warnings[0].context, { name: 'Error', code: 'E_BOOM' });
  assert.equal(JSON.stringify(warnings).includes('/tmp/secret'), false);
  assert.equal(
    Object.hasOwn(throwing.update({ icpNumber: 'no-cleanup' }), 'retentionCleanup'),
    false,
  );

  const returnedError = create(() => ({ error: 'cleanup exploded' }));
  const second = returnedError.update({ versionRetentionCount: 12 });
  assert.equal(second.retentionCleanup?.status, 'failed');
  assert.equal(warnings.length, 2);

  const ok = create(() => ({ deleted: 7 }));
  const done = ok.update({ versionRetentionCount: 15 });
  assert.deepEqual(done.retentionCleanup, { status: 'done', deleted: 7 });
});

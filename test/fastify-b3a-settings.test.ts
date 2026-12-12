/*
 * B3a-AC-02：settings 读取/更新白名单、严格类型、原子性、密钥掩码/密文、
 * 并发 last-write-wins 与审计。直接查询 3.0 临时库验证落库。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3a, createB3aApp, inject, setupAdmin } from './helpers/b3a-app.ts';
import { createSettingsService } from '../src/modules/settings/core/service.js';
import { DEFAULT_AI_BASE_URL } from '../src/modules/settings/core/constants.js';
import type { PlatformDatabase } from '../src/types/db.js';

const SENTINEL = 'sk-b3a-settings-sentinel-1234567890';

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
  assert.equal(body.settings.aiApiKeySet, false);
  assert.ok(['request', 'relative'].includes(body.publicBase.urlSource));
});

test('PUT 新字段名映射、密文/掩码与清除', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  const update = await request('PUT', '/api/v1/settings', {
    aiBaseUrl: 'https://ai.example.test/v1',
    aiModel: 'b3a-model',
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
    aiApiKey: SENTINEL,
    versionRetentionCount: 20,
    versionRetentionDays: 40,
  });
  assert.equal(update.statusCode, 200, update.payload);
  const updated = JSON.parse(update.payload).data.settings;
  assert.equal(updated.aiModel, 'b3a-model');
  assert.equal(updated.aiApiKeySet, true);
  assert.ok(updated.aiApiKeyMask);
  assert.ok(!updated.aiApiKeyMask.includes(SENTINEL));
  assert.ok(!update.payload.includes(SENTINEL), '响应不得含明文 key');

  assert.equal(setting(db, 'ai_base_url'), 'https://ai.example.test/v1');
  assert.equal(setting(db, 'ai_model'), 'b3a-model');
  assert.equal(setting(db, 'icp_number'), 'TEST-ICP-1');
  assert.equal(setting(db, 'subscription_check_auto'), '0');
  assert.equal(setting(db, 'subscription_check_interval_hours'), '12');
  assert.equal(setting(db, 'subscription_check_flow_threshold'), '75');
  assert.equal(setting(db, 'subscription_check_expire_days'), '10');
  assert.equal(setting(db, 'book_source_check_interval_hours'), '72');
  assert.equal(setting(db, 'aggregate_expiry_reminder_days'), '14');
  assert.equal(updated.aggregateExpiryReminderDays, 14);
  assert.equal(setting(db, 'version_retention_count'), '20');
  const cipher = setting(db, 'ai_api_key');
  assert.match(cipher, /^v1\./);
  assert.ok(!cipher.includes(SENTINEL));

  const cleared = await request('PUT', '/api/v1/settings', { aiApiKey: '' });
  assert.equal(cleared.statusCode, 200);
  assert.equal(JSON.parse(cleared.payload).data.settings.aiApiKeySet, false);
  assert.equal(setting(db, 'ai_api_key'), '');
});

test('非法字段整单 422、不落任何字段；旧字段名/未知字段/严格类型', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  await request('PUT', '/api/v1/settings', { aiModel: 'old-model', logRetentionDays: '90' });

  const atomic = await request('PUT', '/api/v1/settings', {
    aiModel: 'should-not-write',
    publicBaseUrl: 'https://bad.example.test/?q=1',
  });
  assert.equal(atomic.statusCode, 422);
  assert.equal(JSON.parse(atomic.payload).error.code, 'validation_failed');
  assert.equal(setting(db, 'ai_model'), 'old-model');
  assert.equal(setting(db, 'public_base_url'), undefined);

  const cases: Array<[Record<string, unknown>, string]> = [
    [{ aiModel: 'x', unknownField: 1 }, 'body.unknownField'],
    [{ aiModel: 'x', checkAutoEnabled: true }, 'body.checkAutoEnabled'],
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
  for (const [payload, path] of cases) {
    const res = await request('PUT', '/api/v1/settings', { aiModel: 'keeper', ...payload });
    assert.equal(res.statusCode, 422, `${JSON.stringify(payload)} -> ${res.payload}`);
    const error = JSON.parse(res.payload).error;
    assert.equal(error.code, 'validation_failed');
    assert.ok(
      error.fieldErrors.some((entry: { path: string }) => entry.path === path),
      `${JSON.stringify(payload)} 缺少 ${path}：${res.payload}`,
    );
    assert.equal(setting(db, 'ai_model'), 'old-model', '非法请求不得落任何字段');
  }

  const empty = await request('PUT', '/api/v1/settings', {});
  assert.equal(empty.statusCode, 200);
  assert.equal(setting(db, 'ai_model'), 'old-model');
});

test('aiBaseUrl 非法 scheme/userinfo/端口/空白整单 422 且不落字段', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  await request('PUT', '/api/v1/settings', { aiModel: 'old-model' });

  for (const aiBaseUrl of [
    'ftp://ai.example.test/v1',
    'file:///tmp/model.bin',
    'http://user:pass@ai.example.test/v1',
    'http://ai.example.test:99999/v1',
    'http://ai.example.test:abc/v1',
    'http://ai.example.test:0/v1',
    'http://ai.example.test/v 1',
  ]) {
    const res = await request('PUT', '/api/v1/settings', { aiModel: 'keeper', aiBaseUrl });
    assert.equal(res.statusCode, 422, `${aiBaseUrl} -> ${res.payload}`);
    assert.equal(JSON.parse(res.payload).error.code, 'validation_failed');
    assert.ok(
      JSON.parse(res.payload).error.fieldErrors.some(
        (entry: { path: string }) => entry.path === 'body.aiBaseUrl',
      ),
      res.payload,
    );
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
    values.map((days) =>
      request({ logRetentionDays: String(days), aiModel: `concurrent-${days}` }),
    ),
  );
  for (const res of responses) assert.equal(res.statusCode, 200, res.payload);

  const storedDays = Number(setting(db, 'log_retention_days'));
  assert.ok(values.includes(storedDays));
  assert.equal(setting(db, 'ai_model'), `concurrent-${storedDays}`);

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

test('aiBaseUrl：保留回环（内网 AI 上游），http(s)/无 userinfo/端口/空白校验', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);

  for (const aiBaseUrl of [
    'http://127.0.0.1:11434/v1',
    'http://localhost:8080/v1',
    'https://ai.example.test/v1',
    '',
  ]) {
    const res = await request('PUT', '/api/v1/settings', { aiBaseUrl });
    assert.equal(res.statusCode, 200, `${aiBaseUrl} -> ${res.payload}`);
  }
  assert.equal(setting(db, 'ai_base_url'), DEFAULT_AI_BASE_URL, '空串按默认地址回落');
});

test('secret.key 缺失：带 aiApiKey 的 PUT 500 且整单不落任何字段', async (t) => {
  const context = await createB3aApp({ withSecretKey: false });
  t.after(() => closeB3a(context));
  const { app, db } = context;
  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  const sentinel = 'sk-b3a-no-key-sentinel-1234567890';

  const failed = await request('PUT', '/api/v1/settings', {
    aiModel: 'should-not-write',
    logRetentionDays: '30',
    aiApiKey: sentinel,
  });
  assert.equal(failed.statusCode, 500, failed.payload);
  const error = JSON.parse(failed.payload).error;
  assert.equal(error.code, 'internal_error');
  assert.ok(!failed.payload.includes(sentinel));
  assert.equal(setting(db, 'ai_model'), undefined, '预加密失败前不得写入任何字段');
  assert.equal(setting(db, 'log_retention_days'), undefined);
  assert.equal(setting(db, 'ai_api_key'), undefined);

  const noSecret = await request('PUT', '/api/v1/settings', { aiModel: 'ok-without-key' });
  assert.equal(noSecret.statusCode, 200);
  assert.equal(setting(db, 'ai_model'), 'ok-without-key');
  const clear = await request('PUT', '/api/v1/settings', { aiApiKey: '' });
  assert.equal(clear.statusCode, 200);
  const view = await request('GET', '/api/v1/settings');
  assert.equal(JSON.parse(view.payload).data.settings.aiApiKeySet, false);
});

test('settings.update 审计 fields 覆盖新字段名/aiBudgetEnforcement 且不含密钥明文', async (t) => {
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
    aiApiKey: SENTINEL,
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
    'aiApiKey',
  ]) {
    assert.ok(detail.fields.includes(field), `fields 缺少 ${field}：${row.detail}`);
  }
  assert.ok(
    detail.changes.some((entry: { field: string }) => entry.field === 'aiBudgetEnforcement'),
    'changes 缺少 aiBudgetEnforcement',
  );
  assert.ok(!row.detail.includes(SENTINEL), '审计不得包含密钥明文');
});

test('设置写入事务：中途失败回滚已写字段（不产生半写）', () => {
  const values = new Map([['ai_model', 'old-model']]);
  let writes = 0;
  const service = createSettingsService({
    getSetting: (key, fallback) => (values.has(key) ? values.get(key) : fallback),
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
    () => service.update({ aiModel: 'new-model', logRetentionDays: '30' }),
    /simulated write failure/,
  );
  assert.equal(values.get('ai_model'), 'old-model');
  assert.equal(values.has('log_retention_days'), false);
});

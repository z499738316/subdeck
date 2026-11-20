/*
 * S4-13 C1：settings 更新域特征测试。
 *
 * - 只 import base（471c6b6）已有的 src/settings.js、src/db.js 与 Node 内置；
 *   不 import src/modules/settings/update/**（C2 才存在）。base 裸树可直接运行。
 * - 锁定逐字段省略/合法/非法/边界、部分写入顺序（无事务）、AI Key 密文
 *   省略/null 不变与 trim 替换、getSettingsForClient 全值默认快照与导出面。
 * - 合成值带 s413-set- 前缀；AI Key 只以「相等/已变化」布尔关系断言，
 *   不写明文/密文快照；临时 DATA_DIR 用后清理。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s413set-'));
process.env.DATA_DIR = dataDir;

const { db, setSetting } = await import('../src/db.js');
const settings = await import('../src/settings.js');
const { DEFAULT_AI_BASE_URL, getSettingsForClient, readAiConfig, updateSettings } = settings;
const { encryptSecret } = await import('../src/infra/crypto.js');

const FIXTURES = JSON.parse(
  fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'fixtures',
      's413-settings-characterization.json',
    ),
    'utf8',
  ),
);
const USED = new Set();

function expectSnapshot(id, value) {
  assert.equal(USED.has(id), false, `${id} 重复使用`);
  USED.add(id);
  assert.deepEqual(value, FIXTURES[id], `${id} 与 base 快照不一致`);
}

const ALL_KEYS = [
  'ai_base_url',
  'ai_model',
  'public_base_url',
  'icp_number',
  'police_number',
  'ai_thinking_override',
  'ai_thinking_mode',
  'ai_thinking_min_max_tokens',
  'log_retention_days',
  'subscription_check_auto',
  'subscription_check_interval_hours',
  'subscription_check_flow_threshold',
  'subscription_check_expire_days',
  'notification_dedupe_minutes',
  'book_source_check_auto',
  'ai_budget_enforcement',
  'book_source_check_interval_hours',
  'ai_api_key',
  'version_retention_count',
  'version_retention_days',
];

/** assertFieldUpdate 的期望值占位：非法/省略输入应保持调用前的原始值。 */
const KEEP = Symbol('s413-set-keep');

const SENTINEL = {
  ai_base_url: 'https://s413-set.example.test/v1',
  ai_model: 's413-set-model',
  public_base_url: 'https://s413-set.example.test/base',
  icp_number: 's413-set-icp',
  police_number: 's413-set-police',
  ai_thinking_override: 'always',
  ai_thinking_mode: 'passthrough',
  ai_thinking_min_max_tokens: '2048',
  log_retention_days: '30',
  subscription_check_auto: '0',
  subscription_check_interval_hours: '12',
  subscription_check_flow_threshold: '60',
  subscription_check_expire_days: '9',
  notification_dedupe_minutes: '5',
  book_source_check_auto: '1',
  ai_budget_enforcement: '0',
  book_source_check_interval_hours: '72',
  version_retention_count: '40',
  version_retention_days: '90',
};

function rawSettings() {
  const rows = db.prepare('SELECT key, value FROM settings ORDER BY key').all();
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

function seedSentinel() {
  db.prepare('DELETE FROM settings').run();
  for (const [key, value] of Object.entries(SENTINEL)) setSetting(key, value);
  setSetting('ai_api_key', encryptSecret('s413-set-key-sentinel'));
}

/** 每个字段用例前重置为哨兵态，返回原始密文供「不变」比较。 */
function withSentinel(t) {
  seedSentinel();
  t.after(() => db.prepare('DELETE FROM settings').run());
  return rawSettings().ai_api_key;
}

/** 逐字段驱动：输入 → 期望该 key 的原始值；其余 key 全部保持调用前状态。 */
function assertFieldUpdate(fieldKey, input, expectedValue) {
  const before = rawSettings();
  const expected = expectedValue === KEEP ? before[fieldKey] : expectedValue;
  updateSettings(input);
  const after = rawSettings();
  for (const key of ALL_KEYS) {
    if (key === fieldKey) continue;
    assert.equal(after[key], before[key], `${JSON.stringify(input)} 不得改动 ${key}`);
  }
  assert.equal(after[fieldKey], expected, `${JSON.stringify(input)} → ${fieldKey}`);
}

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ */
/* S-default / S-export                                                 */
/* ------------------------------------------------------------------ */

test('S1 全新库默认客户端全值快照 + settings 导出形状', () => {
  db.prepare('DELETE FROM settings').run();
  expectSnapshot('defaults/client', getSettingsForClient());
  const shape = Object.keys(settings)
    .map((name) => ({
      name,
      type: typeof settings[name],
      arity: typeof settings[name] === 'function' ? settings[name].length : null,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  expectSnapshot('exports/settings', shape);
});

/* ------------------------------------------------------------------ */
/* S2 全字段省略：原始行逐字不变（含 AI Key 密文）                        */
/* ------------------------------------------------------------------ */

test('S2 updateSettings({}) 省略矩阵：settings 表与客户端返回完全不变', () => {
  seedSentinel();
  const before = rawSettings();
  const clientBefore = getSettingsForClient();
  const result = updateSettings({});
  assert.deepEqual(rawSettings(), before, '省略全部字段不得写库（AI Key 密文不变）');
  assert.deepEqual(result, clientBefore);
  assert.deepEqual(result, getSettingsForClient(), '返回值与随后读取一致');
});

/* ------------------------------------------------------------------ */
/* S3 aiBaseUrl / aiModel                                               */
/* ------------------------------------------------------------------ */

test('S3 aiBaseUrl trim/去尾斜杠/空回默认；aiModel trim/清空；非字符串忽略', (t) => {
  withSentinel(t);
  assertFieldUpdate(
    'ai_base_url',
    { aiBaseUrl: '  https://s413-set.example.test/v2///  ' },
    'https://s413-set.example.test/v2',
  );
  assertFieldUpdate('ai_base_url', { aiBaseUrl: '' }, DEFAULT_AI_BASE_URL);
  assertFieldUpdate('ai_base_url', { aiBaseUrl: '   ' }, DEFAULT_AI_BASE_URL);
  assertFieldUpdate('ai_base_url', { aiBaseUrl: 123 }, KEEP);
  assertFieldUpdate('ai_model', { aiModel: '  s413-set-next  ' }, 's413-set-next');
  assertFieldUpdate('ai_model', { aiModel: '' }, '');
  assertFieldUpdate('ai_model', { aiModel: null }, KEEP);
});

/* ------------------------------------------------------------------ */
/* S4 publicBaseUrl 校验与部分写入顺序                                    */
/* ------------------------------------------------------------------ */

test('S4 publicBaseUrl 合法归一/空串清除/非法 400 + code + field', (t) => {
  withSentinel(t);
  assertFieldUpdate(
    'public_base_url',
    { publicBaseUrl: ' https://s413-set.example.test/root/ ' },
    'https://s413-set.example.test/root',
  );
  assertFieldUpdate('public_base_url', { publicBaseUrl: '' }, '');
  for (const invalid of [
    'https://s413-set.example.test/?q=1',
    'https://s413-set.example.test/#frag',
    'https://u:p@s413-set.example.test/',
    'ftp://s413-set.example.test/',
  ]) {
    assert.throws(
      () => updateSettings({ publicBaseUrl: invalid }),
      (err) => {
        assert.equal(err.status, 400);
        assert.equal(err.extra?.code, 'invalid_public_base_url');
        assert.equal(err.extra?.field, 'publicBaseUrl');
        return true;
      },
      `${invalid} 应 400`,
    );
    assert.equal(rawSettings().public_base_url, '', '非法输入不改原 public_base_url');
  }
});

test('S4 失败前 aiBaseUrl/aiModel 已写不回滚；后续 icp/thinking 不写', (t) => {
  withSentinel(t);
  const before = rawSettings();
  assert.throws(() =>
    updateSettings({
      aiBaseUrl: 'https://s413-set.example.test/partial',
      aiModel: 's413-set-partial-model',
      publicBaseUrl: 'https://s413-set.example.test/?bad=1',
      icpNumber: 's413-set-should-not-write',
      aiThinkingOverride: 'never',
    }),
  );
  const after = rawSettings();
  assert.equal(after.ai_base_url, 'https://s413-set.example.test/partial', '前序字段已写');
  assert.equal(after.ai_model, 's413-set-partial-model');
  assert.equal(after.public_base_url, before.public_base_url, 'public 保持');
  assert.equal(after.icp_number, before.icp_number, '错误点后字段不写');
  assert.equal(after.ai_thinking_override, before.ai_thinking_override);
});

/* ------------------------------------------------------------------ */
/* S5 体检/预算字段矩阵                                                  */
/* ------------------------------------------------------------------ */

test('S5 checkAutoEnabled/预算开关 只接受 boolean；合法间隔与阈值边界', (t) => {
  withSentinel(t);
  assertFieldUpdate('subscription_check_auto', { checkAutoEnabled: true }, '1');
  assertFieldUpdate('subscription_check_auto', { checkAutoEnabled: false }, '0');
  for (const invalid of ['false', 0, 1, null]) {
    assertFieldUpdate('subscription_check_auto', { checkAutoEnabled: invalid }, KEEP);
  }
  assertFieldUpdate('ai_budget_enforcement', { aiBudgetEnforcement: true }, '1');
  assertFieldUpdate('ai_budget_enforcement', { aiBudgetEnforcement: false }, '0');
  for (const invalid of ['true', 0, 1, null]) {
    assertFieldUpdate('ai_budget_enforcement', { aiBudgetEnforcement: invalid }, KEEP);
  }
  assertFieldUpdate('book_source_check_auto', { bookSourceCheckAutoEnabled: false }, '0');
  assertFieldUpdate('book_source_check_auto', { bookSourceCheckAutoEnabled: 'x' }, KEEP);
  assertFieldUpdate('subscription_check_interval_hours', { checkIntervalHours: 6 }, '6');
  for (const invalid of [5, 25, '', 6.5, 'abc']) {
    assertFieldUpdate('subscription_check_interval_hours', { checkIntervalHours: invalid }, KEEP);
  }
  assertFieldUpdate('book_source_check_interval_hours', { bookSourceCheckIntervalHours: 72 }, '72');
  assertFieldUpdate('book_source_check_interval_hours', { bookSourceCheckIntervalHours: 48 }, KEEP);
});

test('S5 checkFlowThreshold/checkExpireDays/notificationDedupeMinutes 边界', (t) => {
  withSentinel(t);
  for (const ok of [50, 95, '50', ' 95 ']) {
    assertFieldUpdate(
      'subscription_check_flow_threshold',
      { checkFlowThreshold: ok },
      String(ok).trim(),
    );
  }
  for (const invalid of [49, 96, 50.5, -1, '', 'abc', null]) {
    assertFieldUpdate('subscription_check_flow_threshold', { checkFlowThreshold: invalid }, KEEP);
  }
  for (const ok of [1, 30]) {
    assertFieldUpdate('subscription_check_expire_days', { checkExpireDays: ok }, String(ok));
  }
  for (const invalid of [0, 31, 1.5, -1, '', 'abc']) {
    assertFieldUpdate('subscription_check_expire_days', { checkExpireDays: invalid }, KEEP);
  }
  for (const ok of [1, 60]) {
    assertFieldUpdate('notification_dedupe_minutes', { notificationDedupeMinutes: ok }, String(ok));
  }
  for (const invalid of [0, 61, 1.5, -1, '', 'abc', Number.MAX_SAFE_INTEGER + 2]) {
    assertFieldUpdate('notification_dedupe_minutes', { notificationDedupeMinutes: invalid }, KEEP);
  }
});

/* ------------------------------------------------------------------ */
/* S6 AI Key：省略/null 密文不变；trim 替换；纯空白清除                    */
/* ------------------------------------------------------------------ */

test('S6 AI Key 省略/null 密文逐字不变；trim 替换；空白清除；响应无明文/密文', (t) => {
  const cipher = withSentinel(t);
  for (const input of [{}, { aiApiKey: undefined }, { aiApiKey: null }]) {
    updateSettings(input);
    assert.equal(rawSettings().ai_api_key, cipher, '省略/undefined/null 密文不变');
  }
  assert.equal(readAiConfig().apiKey, 's413-set-key-sentinel', '进程内可读出合成原值');
  const replaced = updateSettings({ aiApiKey: '  s413-set-key-next  ' });
  const nextCipher = rawSettings().ai_api_key;
  assert.notEqual(nextCipher, cipher, '替换后密文变化');
  assert.equal(nextCipher.includes('s413-set-key-next'), false, '密文不含明文');
  assert.equal(readAiConfig().apiKey, 's413-set-key-next', 'trim 后保存');
  assert.equal(replaced.aiApiKeySet, true);
  assert.equal(replaced.aiApiKeyMask.includes('s413-set-key-next'), false);
  const cleared = updateSettings({ aiApiKey: '   ' });
  assert.equal(rawSettings().ai_api_key, '', '纯空白清除');
  assert.equal(cleared.aiApiKeySet, false);
  assert.equal(cleared.aiApiKeyMask, '');
  assert.equal(JSON.stringify(cleared).includes('s413-set-key-next'), false);
});

/* ------------------------------------------------------------------ */
/* S7 版本保留策略：宽松写入边界与单字段省略                               */
/* ------------------------------------------------------------------ */

test('S7 versionRetentionCount/Days 合法边界接受，非法忽略，互不影响', (t) => {
  withSentinel(t);
  for (const ok of [10, 200, '10', ' 200 ']) {
    assertFieldUpdate('version_retention_count', { versionRetentionCount: ok }, String(ok).trim());
  }
  for (const invalid of [9, 201, 1.5, '1e2', '', {}, null]) {
    assertFieldUpdate('version_retention_count', { versionRetentionCount: invalid }, KEEP);
  }
  for (const ok of [30, 365]) {
    assertFieldUpdate('version_retention_days', { versionRetentionDays: ok }, String(ok));
  }
  for (const invalid of [29, 366, 1.5, '1e2', '', {}, null]) {
    assertFieldUpdate('version_retention_days', { versionRetentionDays: invalid }, KEEP);
  }
  const daysBefore = updateSettings({}).versionRetentionDays;
  const client = updateSettings({ versionRetentionCount: 60 });
  assert.equal(client.versionRetentionCount, 60, '客户端数值类型');
  assert.equal(client.versionRetentionDays, daysBefore, '另一字段不受影响');
});

/* ------------------------------------------------------------------ */
/* S8 快照键一致性                                                      */
/* ------------------------------------------------------------------ */

test('S8 本文件用到的快照键与 fixtures 一一对应', () => {
  assert.deepEqual([...USED].sort(), Object.keys(FIXTURES).sort());
});

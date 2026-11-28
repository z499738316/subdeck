import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * S4-9 C1 特征测试（真实缺口，prep/test-plan §3.2）：
 * - Q1 insertResource 的 SQL 字面量与 45 个参数绑定顺序快照；
 * - Q2 updateResource 普通/保留/resetSourceSync 三路径的语句序列与参数快照；
 * - Q3 rowToResource 读路径对损坏 ai_endpoints / ai_budget 的兜底回落。
 * 期望值从拆分前 src/db.js（BASE）逐字抄录冻结，不得运行时从实现生成。
 * AI 多模型 P1a 增加 ai_models 列/参数槽位，快照按新契约同步扩展。
 * 数据均为 s49q-* 合成哨兵。
 */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s49-query-'));
process.env.DATA_DIR = dataDir;

const { db, findResourceById, insertResource, updateResource, updateResourceAiKeyStrategy } =
  await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ---------------- 冻结模板（从 BASE src/db.js 逐字抄录） ---------------- */

const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const INSERT_SQL = `INSERT INTO resources
        (slug, name, kind, rule_type, behavior, format, interval, description, content, source_url,
         source_auto_update, source_interval, source_synced_at, source_checked_at, source_error,
         ai_protocol, ai_endpoints, ai_base_url, ai_model, ai_models,
         ai_model_type, ai_capabilities, ai_type_config, ai_limits,
         ai_auth, ai_key, ai_allow_private,
         ai_thinking_policy, ai_price_input, ai_price_output, ai_price_cache_write,
         ai_price_cache_read, ai_price_request, ai_multiplier, ai_pricing_configured,
         ai_billing_mode, ai_billing_expression, ai_billing_unit, ai_billing_unit_size,
         ai_billing_unit_price, ai_budget, ai_key_strategy,
         access_token, enabled, revision, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?, '',
               ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?,
               ?, ?, ?, ?, ?, ?, ?,
               ?, ?, 1, ?, ?)`;

const UPDATE_SQL = `UPDATE resources SET
      slug = ?, name = ?, kind = ?, rule_type = ?, behavior = ?, format = ?, interval = ?,
      description = ?, content = ?, source_url = ?, source_auto_update = ?, source_interval = ?,
      ai_protocol = ?, ai_endpoints = ?, ai_base_url = ?, ai_model = ?, ai_models = ?,
      ai_model_type = ?, ai_capabilities = ?, ai_type_config = ?, ai_limits = ?,
      ai_auth = ?, ai_key = ?,
      ai_allow_private = ?, ai_thinking_policy = ?,
      ai_price_input = ?, ai_price_output = ?, ai_price_cache_write = ?, ai_price_cache_read = ?,
      ai_price_request = ?, ai_multiplier = ?, ai_pricing_configured = ?,
      ai_billing_mode = ?, ai_billing_expression = ?, ai_billing_unit = ?,
      ai_billing_unit_size = ?, ai_billing_unit_price = ?, ai_budget = ?, ai_key_strategy = ?,
      access_token = ?, enabled = ?,
      revision = revision + 1, updated_at = ?
     WHERE id = ?`;

const RESET_SYNC_SQL = `UPDATE resources SET source_synced_at = NULL, source_checked_at = NULL, source_error = ''
       WHERE id = ?`;

const KEY_STRATEGY_SQL =
  'UPDATE resources SET ai_key_strategy = ?, revision = revision + 1, updated_at = ? WHERE id = ?';
const SELECT_ALL_SQL = 'SELECT * FROM resources WHERE id = ?';
const PRESERVE_SELECTS = [
  'SELECT ai_key FROM resources WHERE id = ?',
  'SELECT ai_budget FROM resources WHERE id = ?',
  'SELECT ai_key_strategy FROM resources WHERE id = ?',
  'SELECT ai_model_type, ai_capabilities, ai_type_config, ai_limits, ai_models FROM resources WHERE id = ?',
];

/* ---------------- Q1：insert 快照（哨兵输入 + 冻结期望） ---------------- */

const INSERT_INPUT = {
  slug: 's49q-insert',
  name: 'S49Q Insert Sentinel',
  kind: 'ai_model',
  ruleType: 'domain',
  behavior: 'classical',
  format: 'yaml',
  interval: 1234,
  description: 'S49Q insert description',
  content: 'S49Q-CONTENT',
  sourceUrl: 'https://s49q.example.test/feed',
  sourceAutoUpdate: false,
  sourceInterval: 777,
  accessToken: 's49q-access-token',
  enabled: false,
  aiKeyCipher: 'S49Q-FAKE-CIPHER',
  ai: {
    protocol: 'openai',
    endpoints: [
      { type: 'openai', path: '/s49q/a', method: 'POST' },
      { type: 'openai-response', path: '/s49q/b', method: 'GET' },
    ],
    baseUrl: 'https://s49q.example.test/base',
    model: 's49q-model',
    modelType: 'chat',
    capabilities: ['s49q-cap-a', 's49q-cap-b'],
    typeConfig: { s49qType: 'tv' },
    limits: { s49qLimit: 9 },
    auth: 'none',
    allowPrivate: true,
    thinkingPolicy: 'never',
    keyStrategy: 'first',
    budget: { enabled: true, dailyTokens: 12345, softPercent: 55, hardAction: 'warn' },
    pricing: {
      mode: 'per_request',
      expression: 's49q-expression',
      input: 0.101,
      output: 0.202,
      cacheWrite: 0.303,
      cacheRead: 0.404,
      request: 0.505,
      multiplier: 7,
      unitPrice: 0.606,
      configured: true,
    },
  },
};

const INSERT_ENDPOINTS_JSON =
  '[{"type":"openai","path":"/s49q/a","method":"POST"},{"type":"openai-response","path":"/s49q/b","method":"GET"}]';
const INSERT_BUDGET_JSON =
  '{"enabled":true,"dailyTokens":12345,"monthlyTokens":null,"dailyCost":null,"monthlyCost":null,"softPercent":55,"hardAction":"warn"}';
// 未提交 models 时 insert 用单模型 ai.model 回填单条；update 未提交 models 时保留旧列。
// 2026-11-26 契约：行内只有 model/mappings/enabled/type/endpoints（+可选 pricing），
// 旧 upstream/capabilities/typeConfig 不落库；此处未提交行端点，落库为空数组。
const INSERT_MODELS_JSON =
  '[{"model":"s49q-model","mappings":["s49q-model"],"enabled":true,"type":"","endpoints":[]}]';
const FIXTURE_MODELS_JSON =
  '[{"model":"fixture-model","mappings":["fixture-model"],"enabled":true,"type":"","endpoints":[]}]';

const EXPECTED_INSERT_ARGS = [
  's49q-insert',
  'S49Q Insert Sentinel',
  'ai_model',
  'domain',
  'classical',
  'yaml',
  1234,
  'S49Q insert description',
  'S49Q-CONTENT',
  'https://s49q.example.test/feed',
  0,
  777,
  '<ts>',
  '<ts>',
  'openai',
  INSERT_ENDPOINTS_JSON,
  'https://s49q.example.test/base',
  's49q-model',
  INSERT_MODELS_JSON,
  'chat',
  '["s49q-cap-a","s49q-cap-b"]',
  '{"s49qType":"tv"}',
  '{"s49qLimit":9}',
  'none',
  'S49Q-FAKE-CIPHER',
  1,
  'never',
  0.101,
  0.202,
  0.303,
  0.404,
  0.505,
  7,
  1,
  'per_request',
  's49q-expression',
  'tokens',
  1000000,
  0.606,
  INSERT_BUDGET_JSON,
  'first',
  's49q-access-token',
  0,
  '<ts>',
  '<ts>',
];

const ROW_NORMALIZED_KEYS = [
  'id',
  'revision',
  'created_at',
  'updated_at',
  'source_synced_at',
  'source_checked_at',
];

const EXPECTED_INSERT_ROW = {
  id: '<id>',
  slug: 's49q-insert',
  name: 'S49Q Insert Sentinel',
  kind: 'ai_model',
  behavior: 'classical',
  format: 'yaml',
  interval: 1234,
  description: 'S49Q insert description',
  content: 'S49Q-CONTENT',
  access_token: 's49q-access-token',
  enabled: 0,
  revision: '<revision>',
  created_at: '<created_at>',
  updated_at: '<updated_at>',
  source_url: 'https://s49q.example.test/feed',
  source_auto_update: 0,
  source_interval: 777,
  source_synced_at: '<source_synced_at>',
  source_checked_at: '<source_checked_at>',
  source_error: '',
  rule_type: 'domain',
  ai_protocol: 'openai',
  ai_base_url: 'https://s49q.example.test/base',
  ai_model: 's49q-model',
  ai_models: INSERT_MODELS_JSON,
  ai_auth: 'none',
  ai_key: 'S49Q-FAKE-CIPHER',
  ai_allow_private: 1,
  ai_thinking_policy: 'never',
  ai_endpoints: INSERT_ENDPOINTS_JSON,
  ai_price_input: 0.101,
  ai_price_output: 0.202,
  ai_price_cache_write: 0.303,
  ai_price_cache_read: 0.404,
  ai_price_request: 0.505,
  ai_multiplier: 7,
  ai_pricing_configured: 1,
  ai_billing_mode: 'per_request',
  ai_billing_expression: 's49q-expression',
  ai_billing_unit: 'tokens',
  ai_billing_unit_size: 1000000,
  ai_billing_unit_price: 0.606,
  ai_budget: INSERT_BUDGET_JSON,
  ai_key_strategy: 'first',
  ai_model_type: 'chat',
  ai_capabilities: '["s49q-cap-a","s49q-cap-b"]',
  ai_type_config: '{"s49qType":"tv"}',
  ai_limits: '{"s49qLimit":9}',
  tvbox_epg_template: '',
  tvbox_logo_template: '',
  merged_into: null,
};

/* ---------------- Q2：update 三路径快照 ---------------- */

function insertUpdateFixture(slug) {
  return insertResource({
    slug,
    name: 'S49Q Fixture',
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 111,
    description: 'fixture-desc',
    content: 'fixture-content',
    sourceUrl: 'https://s49q.example.test/source',
    sourceInterval: 222,
    accessToken: 's49q-fixture-token',
    enabled: true,
    aiKeyCipher: 'S49Q-FIXTURE-CIPHER',
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://s49q.example.test/base',
      model: 'fixture-model',
      modelType: 'chat',
      capabilities: ['fixture-cap'],
      typeConfig: { fixtureType: 1 },
      limits: { fixtureLimit: 2 },
      auth: 'auto',
      allowPrivate: false,
      thinkingPolicy: 'auto',
      keyStrategy: 'rotate',
      budget: { enabled: false },
      pricing: { mode: 'usage' },
    },
  }).id;
}

const NORMAL_UPDATE_INPUT = {
  slug: 's49q-normal',
  name: 'S49Q Normal Update',
  kind: 'ai_model',
  ruleType: 'domain',
  behavior: 'classical',
  format: 'yaml',
  interval: 333,
  description: 'normal-desc',
  content: 'normal-content',
  sourceUrl: 'https://s49q.example.test/normal',
  sourceInterval: 444,
  accessToken: 's49q-normal-token',
  enabled: false,
  aiKeyCipher: 'S49Q-NORMAL-CIPHER',
  ai: {
    protocol: 'openai',
    endpoints: [
      { type: 'openai', path: '/s49q/n1', method: 'POST' },
      { type: 'openai-response', path: '/s49q/n2', method: 'GET' },
    ],
    baseUrl: 'https://s49q.example.test/normal-base',
    model: 'normal-model',
    modelType: 'chat',
    capabilities: ['normal-cap-1', 'normal-cap-2'],
    typeConfig: { normalType: 3 },
    limits: { normalLimit: 4 },
    auth: 'none',
    allowPrivate: true,
    thinkingPolicy: 'never',
    keyStrategy: 'first',
    budget: { enabled: true, monthlyCost: 9.5 },
    pricing: {
      mode: 'per_request',
      expression: 'normal-expression',
      input: 1.1,
      output: 2.2,
      cacheWrite: 3.3,
      cacheRead: 4.4,
      request: 5.5,
      multiplier: 6,
      unitPrice: 7.7,
      configured: true,
    },
  },
};

const NORMAL_ENDPOINTS_JSON =
  '[{"type":"openai","path":"/s49q/n1","method":"POST"},{"type":"openai-response","path":"/s49q/n2","method":"GET"}]';
const NORMAL_BUDGET_JSON =
  '{"enabled":true,"dailyTokens":null,"monthlyTokens":null,"dailyCost":null,"monthlyCost":9.5,"softPercent":80,"hardAction":"reject"}';

const EXPECTED_NORMAL_ARGS = [
  's49q-normal',
  'S49Q Normal Update',
  'ai_model',
  'domain',
  'classical',
  'yaml',
  333,
  'normal-desc',
  'normal-content',
  'https://s49q.example.test/normal',
  1,
  444,
  'openai',
  NORMAL_ENDPOINTS_JSON,
  'https://s49q.example.test/normal-base',
  'normal-model',
  FIXTURE_MODELS_JSON,
  'chat',
  '["normal-cap-1","normal-cap-2"]',
  '{"normalType":3}',
  '{"normalLimit":4}',
  'none',
  'S49Q-NORMAL-CIPHER',
  1,
  'never',
  1.1,
  2.2,
  3.3,
  4.4,
  5.5,
  6,
  1,
  'per_request',
  'normal-expression',
  'tokens',
  1000000,
  7.7,
  NORMAL_BUDGET_JSON,
  'first',
  's49q-normal-token',
  0,
  '<ts>',
  '<id>',
];

const EXPECTED_NORMAL_ROW = {
  id: '<id>',
  slug: 's49q-normal',
  name: 'S49Q Normal Update',
  kind: 'ai_model',
  behavior: 'classical',
  format: 'yaml',
  interval: 333,
  description: 'normal-desc',
  content: 'normal-content',
  access_token: 's49q-normal-token',
  enabled: 0,
  revision: '<revision>',
  created_at: '<created_at>',
  updated_at: '<updated_at>',
  source_url: 'https://s49q.example.test/normal',
  source_auto_update: 1,
  source_interval: 444,
  source_synced_at: '<source_synced_at>',
  source_checked_at: '<source_checked_at>',
  source_error: '',
  rule_type: 'domain',
  ai_protocol: 'openai',
  ai_base_url: 'https://s49q.example.test/normal-base',
  ai_model: 'normal-model',
  ai_models: FIXTURE_MODELS_JSON,
  ai_auth: 'none',
  ai_key: 'S49Q-NORMAL-CIPHER',
  ai_allow_private: 1,
  ai_thinking_policy: 'never',
  ai_endpoints: NORMAL_ENDPOINTS_JSON,
  ai_price_input: 1.1,
  ai_price_output: 2.2,
  ai_price_cache_write: 3.3,
  ai_price_cache_read: 4.4,
  ai_price_request: 5.5,
  ai_multiplier: 6,
  ai_pricing_configured: 1,
  ai_billing_mode: 'per_request',
  ai_billing_expression: 'normal-expression',
  ai_billing_unit: 'tokens',
  ai_billing_unit_size: 1000000,
  ai_billing_unit_price: 7.7,
  ai_budget: NORMAL_BUDGET_JSON,
  ai_key_strategy: 'first',
  ai_model_type: 'chat',
  ai_capabilities: '["normal-cap-1","normal-cap-2"]',
  ai_type_config: '{"normalType":3}',
  ai_limits: '{"normalLimit":4}',
  tvbox_epg_template: '',
  tvbox_logo_template: '',
  merged_into: null,
};

function toggleInput(slug, name, token) {
  return {
    slug,
    name,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 555,
    description: 'toggle-desc',
    content: 'toggle-content',
    sourceUrl: 'https://s49q.example.test/source',
    sourceInterval: 666,
    accessToken: token,
    enabled: false,
  };
}

const PRESERVE_TOKEN = 's49q-preserve-token';

const EXPECTED_PRESERVE_ARGS = [
  's49q-preserve',
  'S49Q Preserve Update',
  'ai_model',
  '',
  'classical',
  'text',
  555,
  'toggle-desc',
  'toggle-content',
  'https://s49q.example.test/source',
  1,
  666,
  '',
  '[]',
  '',
  '',
  FIXTURE_MODELS_JSON,
  'chat',
  '["fixture-cap"]',
  '{"fixtureType":1}',
  '{"fixtureLimit":2}',
  'auto',
  'S49Q-FIXTURE-CIPHER',
  0,
  'auto',
  0,
  0,
  0,
  0,
  0,
  1,
  0,
  'usage',
  '',
  'tokens',
  1000000,
  0,
  '',
  'rotate',
  PRESERVE_TOKEN,
  0,
  '<ts>',
  '<id>',
];

const EXPECTED_PRESERVE_ROW = {
  id: '<id>',
  slug: 's49q-preserve',
  name: 'S49Q Preserve Update',
  kind: 'ai_model',
  behavior: 'classical',
  format: 'text',
  interval: 555,
  description: 'toggle-desc',
  content: 'toggle-content',
  access_token: PRESERVE_TOKEN,
  enabled: 0,
  revision: '<revision>',
  created_at: '<created_at>',
  updated_at: '<updated_at>',
  source_url: 'https://s49q.example.test/source',
  source_auto_update: 1,
  source_interval: 666,
  source_synced_at: '<source_synced_at>',
  source_checked_at: '<source_checked_at>',
  source_error: '',
  rule_type: '',
  ai_protocol: '',
  ai_base_url: '',
  ai_model: '',
  ai_models: FIXTURE_MODELS_JSON,
  ai_auth: 'auto',
  ai_key: 'S49Q-FIXTURE-CIPHER',
  ai_allow_private: 0,
  ai_thinking_policy: 'auto',
  ai_endpoints: '[]',
  ai_price_input: 0,
  ai_price_output: 0,
  ai_price_cache_write: 0,
  ai_price_cache_read: 0,
  ai_price_request: 0,
  ai_multiplier: 1,
  ai_pricing_configured: 0,
  ai_billing_mode: 'usage',
  ai_billing_expression: '',
  ai_billing_unit: 'tokens',
  ai_billing_unit_size: 1000000,
  ai_billing_unit_price: 0,
  ai_budget: '',
  ai_key_strategy: 'rotate',
  ai_model_type: 'chat',
  ai_capabilities: '["fixture-cap"]',
  ai_type_config: '{"fixtureType":1}',
  ai_limits: '{"fixtureLimit":2}',
  tvbox_epg_template: '',
  tvbox_logo_template: '',
  merged_into: null,
};

/* ---------------- 公共捕获与断言 helper ---------------- */

function captureResourceStatements(fn) {
  const original = db.prepare.bind(db);
  const calls = [];
  db.prepare = (sql) => {
    const stmt = original(sql);
    const record = { sql: String(sql), runArgs: null, getArgs: null };
    calls.push(record);
    const run = stmt.run.bind(stmt);
    stmt.run = (...args) => {
      record.runArgs = args;
      return run(...args);
    };
    const get = stmt.get.bind(stmt);
    stmt.get = (...args) => {
      record.getArgs = args;
      return get(...args);
    };
    return stmt;
  };
  try {
    fn();
  } finally {
    db.prepare = original;
  }
  return calls.filter((call) => call.sql.includes('resources'));
}

function assertArgsFrozen(actual, expected, stampSlots, idSlots = []) {
  const stamps = stampSlots.map((index) => actual[index]);
  for (const stamp of stamps) assert.match(stamp, ISO_RE);
  assert.equal(new Set(stamps).size, 1, '同一语句内时间戳槽必须取同一个 now');
  const mask = (args) =>
    args.map((value, index) =>
      stampSlots.includes(index) || idSlots.includes(index) ? '<slot>' : value,
    );
  assert.deepEqual(mask(actual), mask(expected));
}

function normalizeRow(row) {
  const clone = { ...row };
  for (const key of ROW_NORMALIZED_KEYS) clone[key] = `<${key}>`;
  return clone;
}

function rawRow(id) {
  return db.prepare(SELECT_ALL_SQL).get(Number(id));
}

/* ---------------- Q1 ---------------- */

test('Q1 insertResource：INSERT SQL 字面量、参数绑定顺序与落库行全列快照', () => {
  let inserted;
  const calls = captureResourceStatements(() => {
    inserted = insertResource(INSERT_INPUT);
  });
  assert.deepEqual(
    calls.map((call) => call.sql),
    [INSERT_SQL, SELECT_ALL_SQL],
  );
  assert.equal(calls[0].runArgs.length, 45, 'INSERT 参数槽位总数');
  assertArgsFrozen(calls[0].runArgs, EXPECTED_INSERT_ARGS, [12, 13, 43, 44]);
  const row = rawRow(inserted.id);
  assert.deepEqual(normalizeRow(row), EXPECTED_INSERT_ROW);
  assert.equal(row.revision, 1);
  const stamps = ['created_at', 'updated_at', 'source_synced_at', 'source_checked_at'].map(
    (key) => row[key],
  );
  for (const stamp of stamps) assert.match(stamp, ISO_RE);
  assert.equal(new Set(stamps).size, 1, 'insert 的四个时间戳槽来自同一 now');
});

/* ---------------- Q2 ---------------- */

test('Q2a updateResource 普通路径：未提交 models 时先取旧 ai_models，再主 UPDATE + SELECT *', () => {
  const id = insertUpdateFixture('s49q-normal');
  let updated;
  const calls = captureResourceStatements(() => {
    updated = updateResource(id, NORMAL_UPDATE_INPUT);
  });
  assert.deepEqual(
    calls.map((call) => call.sql),
    [PRESERVE_SELECTS[3], UPDATE_SQL, SELECT_ALL_SQL],
  );
  assert.deepEqual(calls[0].getArgs, [id]);
  assert.equal(calls[1].runArgs.length, 43, '主 UPDATE 参数槽位总数');
  assertArgsFrozen(calls[1].runArgs, EXPECTED_NORMAL_ARGS, [41], [42]);
  assert.equal(calls[1].runArgs[42], id, '末槽绑定 id');
  const row = rawRow(id);
  assert.deepEqual(normalizeRow(row), EXPECTED_NORMAL_ROW);
  assert.equal(row.revision, 2, 'revision 由 SQL 表达式自增');
  assert.equal(updated.revision, 2);
});

test('Q2b updateResource 保留路径：四个保留 SELECT 先于主 UPDATE，顺序与文本逐项冻结', () => {
  const id = insertUpdateFixture('s49q-preserve');
  const calls = captureResourceStatements(() => {
    updateResource(id, toggleInput('s49q-preserve', 'S49Q Preserve Update', PRESERVE_TOKEN));
  });
  assert.deepEqual(
    calls.map((call) => call.sql),
    [...PRESERVE_SELECTS, UPDATE_SQL, SELECT_ALL_SQL],
  );
  for (const select of calls.slice(0, 4)) assert.deepEqual(select.getArgs, [id]);
  assert.equal(calls[4].runArgs.length, 43);
  assertArgsFrozen(calls[4].runArgs, EXPECTED_PRESERVE_ARGS, [41], [42]);
  assert.equal(calls[4].runArgs[42], id);
  const row = rawRow(id);
  assert.deepEqual(normalizeRow(row), EXPECTED_PRESERVE_ROW);
  assert.equal(row.revision, 2);
  assert.equal(row.created_at, row.source_synced_at, '保留路径不动 insert 时间戳');
  assert.equal(row.created_at, row.source_checked_at);
});

test('Q2c updateResource resetSourceSync 分支：序列首位为重置 UPDATE，参数仅 [id]', () => {
  const id = insertUpdateFixture('s49q-reset');
  const calls = captureResourceStatements(() => {
    updateResource(id, toggleInput('s49q-reset', 'S49Q Reset Update', 's49q-reset-token'), {
      resetSourceSync: true,
    });
  });
  assert.deepEqual(
    calls.map((call) => call.sql),
    [RESET_SYNC_SQL, ...PRESERVE_SELECTS, UPDATE_SQL, SELECT_ALL_SQL],
  );
  assert.deepEqual(calls[0].runArgs, [id], '重置 UPDATE 参数仅 [Number(id)]');
  const row = rawRow(id);
  assert.equal(row.source_synced_at, null, 'source_synced_at 被重置为 NULL');
  assert.equal(row.source_checked_at, null, 'source_checked_at 被重置为 NULL');
  assert.equal(row.source_error, '');
  assert.equal(row.revision, 2);
});

test('Q2d updateResourceAiKeyStrategy 成功路径：语句序列与 raw 列断言', () => {
  const id = insertUpdateFixture('s49q-strategy');
  const calls = captureResourceStatements(() => {
    updateResourceAiKeyStrategy(id, 'first');
  });
  assert.deepEqual(
    calls.map((call) => call.sql),
    [KEY_STRATEGY_SQL, SELECT_ALL_SQL],
  );
  assert.match(calls[0].runArgs[1], ISO_RE);
  const row = db
    .prepare('SELECT ai_key_strategy, revision FROM resources WHERE id = ?')
    .get(Number(id));
  assert.equal(row.ai_key_strategy, 'first');
  assert.equal(row.revision, 2);
});

/* ---------------- Q3 ---------------- */

function insertBrokenFixture(slug) {
  return insertResource({
    slug,
    name: 'S49Q Broken',
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 100,
    description: '',
    content: '',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      model: 'broken-model',
      modelType: 'chat',
      pricing: { mode: 'usage' },
    },
  }).id;
}

const DEFAULT_ANTHROPIC_ENDPOINTS = [
  { name: 'Anthropic', type: 'anthropic', path: '/v1/messages', method: 'POST' },
];
const DISABLED_BUDGET = {
  enabled: false,
  dailyTokens: null,
  monthlyTokens: null,
  dailyCost: null,
  monthlyCost: null,
  softPercent: 80,
  hardAction: 'reject',
};

test('Q3a rowToResource：损坏 ai_endpoints/ai_budget 读路径回落默认端点与禁用预算', () => {
  const id = insertBrokenFixture('s49q-broken');
  db.prepare(
    "UPDATE resources SET ai_endpoints = '{broken', ai_budget = '{broken' WHERE id = ?",
  ).run(Number(id));
  const ai = findResourceById(id).ai;
  assert.deepEqual(ai.endpoints, DEFAULT_ANTHROPIC_ENDPOINTS);
  assert.deepEqual(ai.budget, DISABLED_BUDGET);
});

test('Q3b rowToResource：ai_endpoints 空数组同样回落 protocol 默认端点', () => {
  const id = insertBrokenFixture('s49q-empty-endpoints');
  db.prepare("UPDATE resources SET ai_endpoints = '[]' WHERE id = ?").run(Number(id));
  assert.deepEqual(findResourceById(id).ai.endpoints, DEFAULT_ANTHROPIC_ENDPOINTS);
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import {
  REALTEST_DIR_ENV,
  assertSnapshotUnchanged,
  realtestDirFromEnv,
  startRealCopyInstance,
} from './helpers/realtest-instance.ts';

/*
 * P5 真库只读副本验证（R01-R10）。
 *
 * master 只读；所有请求只打临时副本实例。真实 slug/name/token/key 只在
 * 运行时内存使用，不写入断言消息或报告；断言失败信息只含固定文案/字段名/计数，
 * 不把真实值交给 assert 的 actual/expected 打印。禁止任何 /v1/* POST 转发与 key reveal；
 * 上游调用在 preload 中被阻断并计数，结束时 netAttempts 必须为 0。
 */

type RealCopy = NonNullable<Awaited<ReturnType<typeof startRealCopyInstance>>>;

type GatewayResult = {
  status: number;
  headers: Record<string, string>;
  body?: { error?: { code?: string } };
};

type GatewayOptions = {
  method?: string;
  headers?: Record<string, string>;
  auth?: boolean;
};

type AiAggregateRow = {
  id: number;
  slug: string;
  name: string;
  access_token: string;
  config: string;
};

type Counts = {
  aiModels: number;
  aiAggregates: number;
  usageCounters: number;
  upstreamKeys: number;
};

type Evidence = {
  copyStarted?: boolean;
  adminUsernameIsString?: boolean;
  masterUnchanged?: boolean;
  tempRemoved?: boolean;
  netAttempts?: number;
  masterSnapshotChecked?: boolean;
  isolationChecked?: boolean;
  authMatrixChecked?: boolean;
  modelsChecked?: boolean;
  methodCorsChecked?: boolean;
  adminReadsChecked?: boolean;
  settingsChecked?: boolean;
  usageReportChecked?: boolean;
  counts?: Counts;
  distributionRows?: { protocols: number; modelTypes: number; scopes: number };
  preCleanupChecked?: boolean;
  coverageGaps?: string[];
};

const masterDir = realtestDirFromEnv();
// 与 P3/P4 真库套件一致：未设置 master 时按条件 skip（标准全量允许 skip），
// 设置 master 时必须 0 skip 且全部执行；不得把缺失 env 伪装成通过。
const skip = masterDir ? false : `${REALTEST_DIR_ENV} 未设置（真库套件条件跳过）`;
const gaps: string[] = [];
const evidence: Evidence = {};
let real: RealCopy | null = null;
let instance: RealCopy['instance'] | null = null;
let aiAggregate: AiAggregateRow | null = null;

function realCopy(): RealCopy {
  const copy = real;
  if (!copy) throw new Error('真库副本未启动');
  return copy;
}

function realInstance(): NonNullable<RealCopy['instance']> {
  const current = instance;
  if (!current) throw new Error('真库副本实例未启动');
  return current;
}

function aggregateRow(): AiAggregateRow {
  const row = aiAggregate;
  if (!row) throw new Error('真库缺少启用且带访问密钥的 AI 聚合');
  return row;
}

const CORS_EXPECT = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers':
    'Content-Type, x-api-key, authorization, anthropic-version, anthropic-beta, x-access-token',
  'access-control-expose-headers': 'request-id, x-request-id',
  'access-control-max-age': '86400',
};

function requireReal() {
  assert.ok(real, '真库副本未启动；设置 SUBDECK_REALTEST_DIR 后必须执行全部用例');
}

function requireAggregate() {
  requireReal();
  assert.ok(aiAggregate, '真库缺少启用且带访问密钥的 AI 聚合（无法验证 /ai 契约）');
}

function summarize(result: GatewayResult) {
  return `status=${result.status} error.code=${result.body?.error?.code || ''}`;
}

function expectStatus(result: GatewayResult, status: number, label: string) {
  assert.equal(result.status, status, `${label} ${summarize(result)}`);
}

function expectJson(result: GatewayResult, label: string) {
  expectStatus(result, 200, label);
  assert.match(result.headers['content-type'] || '', /^application\/json; charset=utf-8$/, label);
}

function expectCors(result: GatewayResult, label: string) {
  for (const [key, value] of Object.entries(CORS_EXPECT)) {
    assert.equal(result.headers[key], value, `${label} 缺少 ${key}`);
  }
}

// 失败信息只允许固定文案/字段名：真库 slug、模型 id 等真实值不能作为 actual/expected
// 交给 assert 打印，改走布尔比较 + 固定 message。
function assertSameWithoutValue(actual: unknown, expected: unknown, label: string) {
  assert.equal(actual === expected, true, label);
}

function gateway(pathname: string, extra: GatewayOptions = {}) {
  return realInstance().request(pathname, { method: 'GET', auth: false, ...extra });
}

function token() {
  return aggregateRow().access_token;
}

function slugPath(suffix: string = '', query: string = '') {
  return `/ai/${aggregateRow().slug}${suffix}${query}`;
}

function tokenQuery() {
  return `?token=${encodeURIComponent(token())}`;
}

function countTable(table: string) {
  return Number(realInstance().query.get(`SELECT COUNT(*) AS n FROM ${table}`).n);
}

before(async () => {
  const started = await startRealCopyInstance();
  if (!started) return;
  real = started;
  instance = started.instance;
  aiAggregate =
    realInstance().query.get(
      `SELECT id, slug, name, access_token, config FROM aggregates
        WHERE kind = 'ai' AND enabled = 1 AND hidden = 0
          AND access_token IS NOT NULL AND access_token <> ''
        ORDER BY id LIMIT 1`,
    ) || null;
  evidence.copyStarted = true;
  evidence.adminUsernameIsString = typeof real.adminUsername === 'string';
});

after(async () => {
  if (!real) return;
  assertSnapshotUnchanged(
    realCopy().masterBefore,
    realCopy().snapshotMaster(),
    '真库 master（用例结束）',
  );
  const dataDir = realInstance().dataDir;
  const disposeEvidence = await real.dispose();
  assert.equal(fs.existsSync(dataDir), false, '临时副本目录未删除');
  assert.equal(disposeEvidence.netAttempts, 0, '真库副本不得有网络尝试');
  evidence.masterUnchanged = true;
  evidence.tempRemoved = true;
  evidence.netAttempts = disposeEvidence.netAttempts;
  evidence.coverageGaps = gaps;
});

test('R01 master 快照：DB/key SHA256、bytes、mtime 未被修改', { skip }, () => {
  requireReal();
  assertSnapshotUnchanged(
    realCopy().masterBefore,
    realCopy().snapshotMaster(),
    '真库 master（R01）',
  );
  assert.equal(
    path.resolve(realInstance().dataDir) === path.resolve(masterDir),
    false,
    'master 不得作为 DATA_DIR',
  );
  assert.equal(
    realInstance().dataDir.startsWith(path.join(os.tmpdir(), 'subdeck-p2cd-real-')),
    true,
  );
  evidence.masterSnapshotChecked = true;
});

test('R02 隔离与 preload：副本启动、隔离写生效、网络日志为空', { skip }, () => {
  requireReal();
  assert.equal(evidence.copyStarted, true);
  const isolationResources = realCopy().isolation.resources;
  assert.ok(isolationResources);
  assert.equal(isolationResources.autoUpdateEnabledAfter, 0, '资源自动同步未隔离');
  const channels = realCopy().isolation.notificationChannels;
  assert.ok(channels);
  if (channels.status === 'disabled') {
    assert.equal(channels.enabledAfter, 0, '通知渠道未隔离');
  } else {
    gaps.push('notification_channels:isolated-skip');
  }
  const netBytes = fs.existsSync(realCopy().netLogPath)
    ? fs.statSync(realCopy().netLogPath).size
    : 0;
  assert.equal(netBytes, 0, '真库副本出现被阻断的网络尝试');
  const stubLog = String(process.env.SUBDECK_REALTEST_STUB_LOG || '');
  assert.equal(stubLog ? fs.existsSync(stubLog) && fs.statSync(stubLog).size > 0 : false, false);
  evidence.isolationChecked = true;
});

test('R03 /ai 鉴权矩阵：四种凭据成功，缺失/错误 401，未知/停用/无密钥 404', { skip }, async () => {
  requireAggregate();
  const headers: Array<Record<string, string>> = [
    { 'x-api-key': token() },
    { authorization: `Bearer ${token()}` },
    { 'x-access-token': token() },
  ];
  for (const entry of headers) {
    const result = await gateway(slugPath(), { headers: entry });
    expectStatus(result, 200, '凭据鉴权');
    expectCors(result, '凭据鉴权');
  }
  expectStatus(await gateway(slugPath('', tokenQuery())), 200, 'query token 鉴权');
  const missing = await gateway(slugPath());
  expectStatus(missing, 401, '缺失凭据');
  assert.equal(missing.headers['www-authenticate'] === 'Bearer', true, '缺失凭据响应头不合法');
  expectCors(missing, '缺失凭据');
  const wrong = await gateway(slugPath(), {
    headers: { authorization: `Bearer ${crypto.randomBytes(16).toString('hex')}` },
  });
  expectStatus(wrong, 401, '错误凭据');
  const unknownSlug = `p5-unknown-${crypto.randomBytes(6).toString('hex')}`;
  expectStatus(await gateway(`/ai/${unknownSlug}`), 404, '未知 slug');
  const disabled =
    realInstance().query.get(
      "SELECT slug FROM aggregates WHERE kind = 'ai' AND enabled = 0 AND hidden = 0 LIMIT 1",
    ) || null;
  const noToken =
    realInstance().query.get(
      `SELECT slug FROM aggregates WHERE kind = 'ai' AND hidden = 0
        AND (access_token IS NULL OR access_token = '') LIMIT 1`,
    ) || null;
  if (disabled) expectStatus(await gateway(`/ai/${disabled.slug}`), 404, '停用聚合');
  else gaps.push('aggregates:no-disabled');
  if (noToken) expectStatus(await gateway(`/ai/${noToken.slug}`), 404, '无密钥聚合');
  else gaps.push('aggregates:no-empty-token');
  evidence.authMatrixChecked = true;
});

test('R04 /ai 信息与模型列表结构合法、未知模型 404、不含访问密钥', { skip }, async () => {
  requireAggregate();
  const info = await gateway(slugPath(), { headers: { 'x-api-key': token() } });
  expectJson(info, '网关信息');
  assert.equal(info.body.kind, 'ai');
  assert.equal(typeof info.body.slug, 'string', '信息响应 slug 字段类型不合法');
  assertSameWithoutValue(info.body.slug, aggregateRow().slug, '信息响应 slug 与公开聚合不一致');
  assert.equal(typeof info.body.endpoints?.models, 'string');
  // 2.6.0 /info 契约：mode + targets（对外名/类型）；不再返回 models 或 priority/weight。
  assert.equal(Object.hasOwn(info.body, 'models'), false, '信息响应不应再返回 models');
  assert.equal(
    info.body.mode === 'primary_backup' || info.body.mode === 'regular',
    true,
    '信息响应 mode 不合法',
  );
  assert.equal(Array.isArray(info.body.targets), true, '信息响应 targets 必须是数组');
  for (const target of info.body.targets) {
    assert.equal(typeof target.name, 'string', '信息 targets 对外名类型不合法');
    assert.equal(typeof target.type, 'string', '信息 targets 类型不合法');
    assert.equal(Object.hasOwn(target, 'resourceId'), false, '信息响应泄露内部资源 id');
    assert.equal(Object.hasOwn(target, 'priority'), false, '信息响应泄露 priority');
    assert.equal(Object.hasOwn(target, 'weight'), false, '信息响应泄露 weight');
  }
  assert.equal(info.text.includes(token()), false, '信息响应泄露访问密钥');
  const models = await gateway(slugPath('/v1/models'), { headers: { 'x-api-key': token() } });
  expectJson(models, '模型列表');
  assert.equal(models.body.object, 'list');
  assert.equal(Array.isArray(models.body.data), true);
  if (models.body.data.length > 0) {
    const first = models.body.data[0];
    assert.equal(typeof first.id, 'string', '模型列表 id 字段类型不合法');
    const detailPath = slugPath(`/v1/models/${encodeURIComponent(first.id)}`);
    const detail = await gateway(detailPath, { headers: { 'x-api-key': token() } });
    expectJson(detail, '模型详情');
    assertSameWithoutValue(detail.body.id, first.id, '模型详情 id 与模型列表不一致');
  } else {
    gaps.push('gateway:no-public-models');
  }
  const unknown = await gateway(slugPath('/v1/models/p5-unknown-model'), {
    headers: { 'x-api-key': token() },
  });
  expectStatus(unknown, 404, '未知模型');
  evidence.modelsChecked = true;
});

test('R05 方法与 CORS/415：OPTIONS 204、405 Allow、未知子路径 404、ASR 415', { skip }, async () => {
  requireAggregate();
  const auth = { 'x-api-key': token() };
  const options = await gateway(slugPath(), { method: 'OPTIONS', headers: auth });
  expectStatus(options, 204, 'OPTIONS');
  expectCors(options, 'OPTIONS');
  const optionsUnknown = await gateway(`/ai/${aggregateRow().slug}/p5-unknown`, {
    method: 'OPTIONS',
    headers: auth,
  });
  expectStatus(optionsUnknown, 204, 'OPTIONS 未知路径');
  const method = await gateway(slugPath(), { method: 'POST', headers: auth });
  expectStatus(method, 405, '错误方法');
  assert.equal(method.headers.allow, 'GET, HEAD');
  expectCors(method, '错误方法');
  const unknownPath = await gateway(slugPath('/v1/p5-unknown'), { headers: auth });
  expectStatus(unknownPath, 404, '未知子路径');
  expectCors(unknownPath, '未知子路径');
  const asr = await gateway(slugPath('/v1/audio/transcriptions'), {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
  });
  expectStatus(asr, 415, 'ASR 非 multipart');
  expectCors(asr, 'ASR 非 multipart');
  evidence.methodCorsChecked = true;
});

test('R06 管理端读取：资源仅 hasKey、聚合与预算可读、上游 Key 仅掩码', { skip }, async () => {
  requireReal();
  const resources = await realInstance().request('/api/v1/resources');
  expectJson(resources, '资源列表');
  assert.equal(Array.isArray(resources.body.data), true);
  assert.equal(resources.text.includes('"ai_key"'), false, '资源列表泄露 ai_key');
  assert.equal(resources.text.includes('key_cipher'), false, '资源列表泄露 key_cipher');
  const aiModels = resources.body.data.filter(
    (item: { kind: string; ai?: { hasKey?: boolean } }) => item.kind === 'ai_model',
  );
  if (aiModels.length === 0) gaps.push('resources:no-ai-model');
  for (const item of aiModels) assert.equal(typeof item.ai?.hasKey, 'boolean');
  const resourceWithKey =
    realInstance().query.get(
      "SELECT id FROM resources WHERE kind = 'ai_model' AND EXISTS (SELECT 1 FROM ai_upstream_keys k WHERE k.resource_id = resources.id) ORDER BY id LIMIT 1",
    ) ||
    realInstance().query.get(
      "SELECT id FROM resources WHERE kind = 'ai_model' ORDER BY id LIMIT 1",
    );
  if (resourceWithKey) {
    const budget = await realInstance().request(
      `/api/v1/resources/${resourceWithKey.id}/ai-budget`,
    );
    expectJson(budget, '资源预算');
    for (const period of ['day', 'month']) {
      assert.equal(typeof budget.body.data.usage?.[period]?.tokens, 'number');
    }
    const keys = await realInstance().request(
      `/api/v1/resources/${resourceWithKey.id}/ai-upstream-keys`,
    );
    expectJson(keys, '上游 Key 列表');
    // 2.6.0 去掉默认密钥概念：只返回有序密钥列表（sort ASC, id ASC）与计数。
    assert.equal(
      Object.hasOwn(keys.body.data, 'defaultKey'),
      false,
      '上游 Key 列表不应再有默认密钥',
    );
    assert.equal(Array.isArray(keys.body.data.items), true);
    assert.equal(
      keys.body.data.count,
      keys.body.data.items.length,
      '上游 Key 列表计数与条目数一致',
    );
    const sorts = keys.body.data.items.map((item: { sort: number }) => item.sort);
    assert.deepEqual(
      sorts,
      [...sorts].sort((a, b) => a - b),
      '上游 Key 列表必须按 sort 升序',
    );
    for (const item of keys.body.data.items) {
      assert.equal(typeof item.mask, 'string', '上游 Key 掩码字段类型不合法');
      assert.equal(Object.hasOwn(item, 'key_cipher'), false, '上游 Key 条目泄露密文');
    }
    assert.equal(keys.text.includes('key_cipher'), false, '上游 Key 列表泄露密文');
  } else {
    gaps.push('resources:no-resource-for-budget');
  }
  evidence.adminReadsChecked = true;
});

test('R06b 管理端读取：AI 聚合与预算可读', { skip }, async () => {
  requireReal();
  if (aiAggregate) {
    const list = await realInstance().request('/api/v1/aggregates');
    expectJson(list, '聚合列表');
    assert.equal(
      list.body.data.some(
        (item: { id: number; kind: string }) => item.id === aggregateRow().id && item.kind === 'ai',
      ),
      true,
    );
    const detail = await realInstance().request(`/api/v1/aggregates/${aggregateRow().id}`);
    expectJson(detail, '聚合详情');
    const budget = await realInstance().request(
      `/api/v1/aggregates/${aggregateRow().id}/ai-budget`,
    );
    expectJson(budget, '聚合预算');
    assert.equal(typeof budget.body.data.usage?.day?.tokens, 'number');
  } else {
    gaps.push('aggregates:no-ai-aggregate');
  }
});

test('R07 设置读取：aiApiKeySet/Mask 不含明文、节假日只读成功', { skip }, async () => {
  requireReal();
  const settings = await realInstance().request('/api/v1/settings');
  expectJson(settings, '设置');
  const value = settings.body.data.settings;
  assert.equal(typeof value, 'object');
  assert.notEqual(value, null);
  assert.equal(typeof value.aiApiKeySet, 'boolean');
  assert.equal(typeof value.aiApiKeyMask, 'string');
  assert.equal(Object.hasOwn(value, 'aiApiKey'), false);
  assert.equal(Object.hasOwn(value, 'apiKey'), false);
  const holidays = await realInstance().request('/api/v1/settings/ai-holidays');
  expectJson(holidays, '节假日');
  assert.equal(typeof holidays.body, 'object');
  assert.notEqual(holidays.body, null);
  evidence.settingsChecked = true;
});

test('R08 用量报表：aggregate/model × day/month 结构合法', { skip }, async () => {
  requireReal();
  for (const scope of ['aggregate', 'model']) {
    for (const period of ['day', 'month']) {
      const result = await realInstance().request(
        `/api/v1/ai/usage?scope=${scope}&period=${period}`,
      );
      expectJson(result, '用量报表');
      assert.equal(result.body.meta.scope, scope);
      assert.equal(result.body.meta.period, period);
      assert.equal(typeof result.body.meta.periodKey, 'string');
      assert.equal(typeof result.body.meta.enforcement, 'boolean');
      assert.equal(Array.isArray(result.body.data), true);
      for (const item of result.body.data) {
        assert.equal(item.scope, scope);
        assert.equal(item.period, period);
        assert.equal(typeof item.name === 'string', true, '用量报表 name 字段类型不合法');
        assert.equal(typeof item.cost, 'number');
        assert.equal(typeof item.costUnknown, 'number');
      }
    }
  }
  evidence.usageReportChecked = true;
});

test('R09 真实数据分布：计数/字段分布可读，缺口只记录不 skip', { skip }, () => {
  requireReal();
  const counts = {
    aiModels: countTable("resources WHERE kind = 'ai_model'"),
    aiAggregates: countTable("aggregates WHERE kind = 'ai'"),
    usageCounters: countTable('ai_usage_counters'),
    upstreamKeys: countTable('ai_upstream_keys'),
  };
  for (const [key, value] of Object.entries(counts)) {
    assert.equal(Number.isInteger(value) && value >= 0, true, `${key} 计数`);
    if (value === 0) gaps.push(key);
  }
  const protocols = realInstance().query.all(
    "SELECT ai_protocol AS value, COUNT(*) AS n FROM resources WHERE kind = 'ai_model' GROUP BY ai_protocol",
  );
  const modelTypes = realInstance().query.all(
    "SELECT ai_model_type AS value, COUNT(*) AS n FROM resources WHERE kind = 'ai_model' GROUP BY ai_model_type",
  );
  const scopes = realInstance().query.all(
    'SELECT scope_type AS value, COUNT(*) AS n FROM ai_usage_counters GROUP BY scope_type',
  );
  for (const rows of [protocols, modelTypes, scopes]) {
    for (const row of rows) {
      assert.equal(typeof row.value, 'string');
      assert.equal(Number.isInteger(Number(row.n)) && Number(row.n) > 0, true);
    }
  }
  assert.equal(
    protocols.reduce((sum: number, row: { n: unknown }) => sum + Number(row.n), 0),
    counts.aiModels,
  );
  assert.equal(
    scopes.reduce((sum: number, row: { n: unknown }) => sum + Number(row.n), 0),
    counts.usageCounters,
  );
  evidence.counts = counts;
  evidence.distributionRows = {
    protocols: protocols.length,
    modelTypes: modelTypes.length,
    scopes: scopes.length,
  };
});

test('R10 清理前复核：master 快照不变、网络日志为空', { skip }, () => {
  requireReal();
  assertSnapshotUnchanged(
    realCopy().masterBefore,
    realCopy().snapshotMaster(),
    '真库 master（R10）',
  );
  const netBytes = fs.existsSync(realCopy().netLogPath)
    ? fs.statSync(realCopy().netLogPath).size
    : 0;
  assert.equal(netBytes, 0, '真库副本出现被阻断的网络尝试');
  evidence.preCleanupChecked = true;
});

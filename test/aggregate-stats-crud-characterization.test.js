/*
 * 统计与行映射 / CRUD 特征测试（S4-10）：在 base（cba28a6）上锁定 rowToAggregate
 * （合成行 + DB 往返）、aggregateStats（经 serializeAggregate().stats 观察六种 kind
 * 的计数口径）与 insertAggregate / updateAggregate / deleteAggregate 的 SQL 效果。
 *
 * - 只 import src/aggregates.js、src/db.js、Node 内置模块与 fixtures，保证同一文件
 *   在拆分前与拆分后都能跑（对内部目录布局无感）；不联网、无 Sub-Store 依赖。
 * - 期望值 test/fixtures/aggregate-stats-crud-characterization.json 由 base 实现生成，
 *   本文件不提供重新生成开关；insert/update 产生的当前时间列在期望值中为 <now>。
 * - 临时 DATA_DIR 用后即删；所有合成对象名带 s410c- 前缀。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeStatsCrudCases } from './fixtures/aggregate-stats-crud-characterization.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-s410stat-'));
process.env.DATA_DIR = dataDir;
delete process.env.SUBSTORE_API_URL;

const api = await import('../src/aggregates.js');
const dbm = await import('../src/db.js');
const RESULTS = computeStatsCrudCases({ api, dbm });

test.after(() => {
  try {
    dbm.db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const fixturePath = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixtures',
  'aggregate-stats-crud-characterization.json',
);
const EXPECTED = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));

test('用例矩阵与期望文件一一对应', () => {
  const ids = Object.keys(RESULTS);
  assert.equal(new Set(ids).size, ids.length, '用例 id 不得重复');
  assert.deepEqual([...ids].sort(), Object.keys(EXPECTED).sort());
});

test('全矩阵快照：行映射 / 统计 / CRUD 效果完整一致', () => {
  for (const [id, result] of Object.entries(RESULTS)) {
    assert.ok(id in EXPECTED, `${id} 缺少期望值`);
    assert.deepStrictEqual(result, EXPECTED[id], id);
    assert.equal(JSON.stringify(result), JSON.stringify(EXPECTED[id]), `${id} 字段顺序`);
  }
});

test('S1 行映射关键语义（人工复核锚点）', () => {
  assert.equal(RESULTS['S1a-null-row'], null);
  assert.equal(EXPECTED['S1b-unknown-kind'].kind, 'substore');
  assert.equal(EXPECTED['S1d-rules-legado'].config.ruleType, 'toc');
  assert.deepEqual(Object.keys(EXPECTED['S1d-rules-legado'].config), ['ruleType']);
  assert.deepEqual(EXPECTED['S1d2-rules-proxy-defaults'].config, {
    ruleType: 'proxy',
    behavior: 'classical',
    format: 'text',
  });
  assert.equal(EXPECTED['S1e-ai-legacy'].config.strategy, 'weighted');
  assert.equal(EXPECTED['S1e-ai-legacy'].config.modelWeights['5'], 10);
  assert.equal('budget' in EXPECTED['S1e-ai-legacy'].config, false);
  assert.equal('budget' in EXPECTED['S1e2-ai-budget'].config, true);
  assert.deepEqual(EXPECTED['S1g-bad-json-columns'].ruleIds, []);
  assert.deepEqual(EXPECTED['S1h-options-merge'].options, {
    mixedPort: 7890,
    allowLan: true,
    ipv6: true,
    dns: 'fake-ip',
  });
});

test('S3 统计口径关键语义', () => {
  assert.deepEqual(EXPECTED['S3-stats-rules-proxy'].stats, {
    ruleType: 'proxy',
    ruleTypeLabel: '代理规则',
    rules: 2,
    enabledRules: 1,
    behavior: 'classical',
    format: 'text',
  });
  assert.deepEqual(Object.keys(EXPECTED['S3-stats-rules-legado'].stats), [
    'ruleType',
    'ruleTypeLabel',
    'rules',
    'enabledRules',
  ]);
  // profile 行读取经 normalizeProfileConfig 宽松归一化：订阅去重、无效规则引用被剔除。
  assert.deepEqual(EXPECTED['S3-stats-profile'].stats, {
    subscriptions: 2,
    enabledSubscriptions: 1,
    rules: 3,
    enabledRules: 2,
    groups: 1,
    final: 'REJECT',
    hasAccessToken: true,
  });
  assert.equal(EXPECTED['S3-stats-profile-plain'].stats.hasAccessToken, false);
  assert.deepEqual(EXPECTED['S3-stats-tvbox'].stats, {
    sources: 3,
    enabledSources: 2,
    customResources: 3,
    enabledCustomResources: 1,
  });
  assert.deepEqual(EXPECTED['S3-stats-ai'].stats, {
    models: 5,
    enabledModels: 3,
    readyModels: 2,
    strategy: 'weighted',
    failover: true,
  });
  assert.deepEqual(EXPECTED['S3-stats-substore'].stats, { formats: 14, subscriptions: 2 });
  assert.equal(EXPECTED['S3-stats-substore'].subscriptions.length, 2);
});

test('S4/S5/S6 SQL 效果关键语义', () => {
  const raw = EXPECTED['S4-insert-raw-row'];
  assert.equal(raw.revision, 1);
  assert.equal(raw.rule_ids, '[21]');
  assert.equal(raw.rule_policies, '{"21":"REJECT"}');
  assert.equal(raw.options, '{}');
  assert.equal(raw.config, '{"subscriptions":["s410c-s4-sub"]}');
  assert.equal(raw.access_token, 's410c-s4-tok');
  assert.equal(raw.enabled, 0);
  assert.equal(raw.hidden, 1);
  assert.equal(raw.cached_content, null);
  assert.equal(raw.cached_at, null);
  const updated = EXPECTED['S5-update-raw-row'];
  assert.equal(updated.revision, 2);
  assert.equal(updated.cached_content, null);
  assert.equal(updated.cached_at, null);
  assert.equal(updated.created_at, '2026-11-01T00:00:33.000Z');
  assert.equal(EXPECTED['S5-tvbox-cache-row'], null);
  assert.equal(EXPECTED['S5-serialize-cache'], null);
  assert.equal(EXPECTED['S6-delete-existing'], true);
  assert.equal(EXPECTED['S6-delete-missing'], false);
  assert.equal(EXPECTED['S6-rows-left'], 0);
  assert.equal(EXPECTED['S6-cache-left'], 0);
});

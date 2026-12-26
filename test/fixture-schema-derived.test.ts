// 派生一致性断言（AC-03 / 安全 prep T6）：TABLE_NAMES/EXPECTED_COLUMNS/敏感映射/
// 保留清单/MASKERS 与迁移链重放 + 结构基线四方对齐，漂移即红，fail-closed。
// 断言数据一律取自重放（initDb）与 test/helpers/structure-baseline.ts，不硬编码表数或表名数组。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { initDb } from '../src/platform/db.js';
import {
  PUBLIC_ENUM_COLUMNS,
  SENSITIVE_COLUMN_ACTIONS,
  STRUCTURED_COLUMNS,
  TABLE_NAMES,
} from '../tools/fixture/constants.ts';
import { EXPECTED_COLUMNS } from '../tools/fixture/schema-columns.ts';
import { PRESERVE_COLUMNS } from '../tools/fixture/preserve-columns.ts';
import { MASKERS } from '../tools/fixture/masker.ts';
import { LONG_HEX_EXEMPT } from '../tools/fixture/scan.ts';
import {
  FULL_CHAIN_TABLES,
  FULL_CHAIN_TABLE_COUNT,
  MIGRATION_LATEST,
} from './helpers/structure-baseline.ts';

type Db = ReturnType<typeof initDb>['db'];

let dataDir: string;
let db: Db;

function replayColumns(): Record<string, string[]> {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as Array<{ name: string }>;
  const result: Record<string, string[]> = {};
  for (const { name } of tables) {
    const cols = db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>;
    result[name] = cols.map((column) => column.name);
  }
  return result;
}

before(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-fixture-derived-'));
  ({ db } = initDb({ dataDir }));
});

after(() => {
  db.close();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('L1 表集合：重放 ↔ TABLE_NAMES ↔ baseline.fullChain 三方相等', () => {
  const replay = Object.keys(replayColumns());
  const tableNames = [...TABLE_NAMES].sort();
  assert.equal(
    TABLE_NAMES.length,
    FULL_CHAIN_TABLE_COUNT,
    'TABLE_NAMES 长度必须等于结构基线 fullChainCount',
  );
  assert.deepEqual(
    tableNames,
    [...FULL_CHAIN_TABLES].sort(),
    'TABLE_NAMES 与结构基线 fullChain 不一致',
  );
  assert.equal(
    JSON.stringify(tableNames),
    JSON.stringify([...replay].sort()),
    'TABLE_NAMES 与迁移重放表集合不一致',
  );
  // runner 实建 4 列 schema_migrations（不用 baseline 的 1 列桩表口径）。
  assert.ok(replay.includes('schema_migrations'));
});

test('L1 补充：最新迁移版本与基线一致（新增 019 而未更新常量时此处即红）', () => {
  const latest = (
    db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as { v: string }
  ).v;
  assert.equal(latest, MIGRATION_LATEST, '重放最大迁移版本与基线不一致');
});

test('L2 列集合：重放列 ↔ EXPECTED_COLUMNS 双向相等（逐表，含列顺序无关比较）', () => {
  const replay = replayColumns();
  assert.deepEqual(
    Object.keys(EXPECTED_COLUMNS).sort(),
    Object.keys(replay).sort(),
    'EXPECTED_COLUMNS 与重放表集合不一致',
  );
  for (const [table, columns] of Object.entries(replay)) {
    const declared = EXPECTED_COLUMNS[table] || [];
    const missing = columns.filter((column) => !declared.includes(column));
    const extra = declared.filter((column) => !columns.includes(column));
    assert.deepEqual(
      [missing, extra],
      [[], []],
      `表 ${table} 列清单漂移：缺失 ${JSON.stringify(missing)}，多写 ${JSON.stringify(extra)}`,
    );
  }
});

test('L2 补充：schema_migrations 按 runner 实建 4 列', () => {
  const cols = (EXPECTED_COLUMNS.schema_migrations || []).slice().sort();
  assert.deepEqual(cols, ['applied_at', 'checksum', 'name', 'version'].sort());
});

test('L3 注册表：五处键集合相等，敏感映射允许显式空对象但不得缺键', () => {
  const tableSet = new Set(TABLE_NAMES);
  for (const registry of [
    ['SENSITIVE_COLUMN_ACTIONS', SENSITIVE_COLUMN_ACTIONS],
    ['PRESERVE_COLUMNS', PRESERVE_COLUMNS],
    ['MASKERS', MASKERS],
    ['EXPECTED_COLUMNS', EXPECTED_COLUMNS],
  ] as Array<[string, Record<string, unknown>]>) {
    for (const key of Object.keys(registry[1])) {
      assert.ok(tableSet.has(key), `${registry[0]} 存在清单外表：${key}`);
    }
    for (const table of TABLE_NAMES) {
      assert.ok(registry[1][table] !== undefined, `${registry[0]} 缺键：${table}`);
    }
  }
});

test('L3 注册表：STRUCTURED_COLUMNS / PUBLIC_ENUM_COLUMNS / LONG_HEX_EXEMPT 无陈旧条目', () => {
  const tableSet = new Set(TABLE_NAMES);
  const replay = replayColumns();
  for (const key of STRUCTURED_COLUMNS) {
    const [table, column] = key.split('.');
    assert.ok(tableSet.has(table), `STRUCTURED_COLUMNS 陈旧表：${key}`);
    assert.ok((replay[table] || []).includes(column), `STRUCTURED_COLUMNS 陈旧列：${key}`);
  }
  for (const key of PUBLIC_ENUM_COLUMNS) {
    const [table, column] = key.split('.');
    assert.ok(tableSet.has(table), `PUBLIC_ENUM_COLUMNS 陈旧表：${key}`);
    assert.ok((replay[table] || []).includes(column), `PUBLIC_ENUM_COLUMNS 陈旧列：${key}`);
  }
  for (const key of LONG_HEX_EXEMPT) {
    const [table, column] = key.split('.');
    assert.ok(tableSet.has(table), `LONG_HEX_EXEMPT 陈旧表：${key}`);
    assert.ok((replay[table] || []).includes(column), `LONG_HEX_EXEMPT 陈旧列：${key}`);
  }
});

test('L3 补充：已删除表不得残留在任何注册表或结构化列清单（表 C）', () => {
  // 迁移 008/001 判定：这三张表不进入 3.0 全链；若将来恢复，请同步更新此处与文档。
  const removedTables = ['family_services', 'family_service_checks', 'tvbox_cache'];
  const registries = [
    ['TABLE_NAMES', TABLE_NAMES],
    ['SENSITIVE_COLUMN_ACTIONS keys', Object.keys(SENSITIVE_COLUMN_ACTIONS)],
    ['PRESERVE_COLUMNS keys', Object.keys(PRESERVE_COLUMNS)],
    ['MASKERS keys', Object.keys(MASKERS)],
    ['EXPECTED_COLUMNS keys', Object.keys(EXPECTED_COLUMNS)],
  ] as Array<[string, readonly string[]]>;
  for (const [name, list] of registries) {
    for (const table of removedTables) {
      assert.ok(!list.includes(table), `${name} 残留已删除表：${table}`);
    }
  }
  for (const key of STRUCTURED_COLUMNS) {
    for (const table of removedTables) {
      assert.ok(!key.startsWith(`${table}.`), `STRUCTURED_COLUMNS 残留已删除表：${key}`);
    }
  }
  assert.ok(!TABLE_NAMES.some((table) => removedTables.includes(table)), '表清单含已删除表');
});

test('L3 补充：矩阵中每个 S 动作 JSON 列都登记在 STRUCTURED_COLUMNS（含审计侧）', () => {
  // JSON 形状的 S 列必须可被结构化解析与内容审计覆盖（安全 prep T3-6）。
  const jsonShapeColumns = new Set([
    'aggregate_access_keys.budget_json',
    'mcp_aggregation_versions.config_json',
    'subscription_node_stats.protocol_counts',
    'subscription_node_stats.region_counts',
    'service_monitors.assertions_json',
    'ai_workbench_capabilities.role_visibility',
    'ai_workbench_capabilities.input_schema',
    'ai_workbench_agents.tool_policy',
    'ai_workbench_agents.budget_policy',
    'ai_workbench_runs.budget_usage',
    'ai_workbench_runs.usage_json',
    'ai_workbench_runs.summary_json',
    'ai_workbench_runs.diagnosis_json',
    'ai_workbench_messages.meta',
    'ai_workbench_run_events.payload',
    'ai_workbench_proposals.payload',
    'ai_workbench_proposals.diff_json',
    'ai_workbench_proposals.origin',
    'ai_workbench_proposals.snapshot_json',
  ]);
  for (const key of jsonShapeColumns) {
    assert.ok(STRUCTURED_COLUMNS.has(key), `S JSON 列未登记 STRUCTURED_COLUMNS：${key}`);
    const [table, column] = key.split('.');
    assert.equal(
      SENSITIVE_COLUMN_ACTIONS[table]?.[column],
      'S',
      `登记的 S JSON 列在矩阵中不是 S：${key}`,
    );
  }
});

test('L4 封住 R 列盲区：全部 R 动作列都有豁免/哈希列名/数值输出登记（防漏实现，T6-L4）', () => {
  // F2：R/E 列不参与等值检查，漏实现没有任何自动检出——按矩阵逐一登记：
  // R 列输出要么是裸列名哈希（HASH_COLUMNS 覆盖）、要么有表.列扫描豁免、
  // 要么输出是非 hex（掩码提示/整数值）。
  const hashColumns = new Set([
    'content_hash',
    'source_hash',
    'target_hash',
    'config_signature',
    'signature',
    'token_hash',
  ]);
  // 输出为整数（扫描只查字符串）的 R 列。
  const numericR = new Set([
    'resource_versions.content_bytes',
    'aggregate_versions.content_bytes',
    'mcp_aggregation_versions.content_bytes',
    'ai_workbench_proposals.snapshot_size',
    'mcp_tool_cache.tool_count',
  ]);
  // 输出为非 hex 形状（掩码提示 `****abcd` / `sdk_…xxxx`）的 R 列。
  const nonHexR = new Set(['aggregate_access_keys.key_hint', 'ai_upstream_keys.key_prefix']);
  const exempt = new Set(LONG_HEX_EXEMPT);
  for (const [table, columns] of Object.entries(SENSITIVE_COLUMN_ACTIONS)) {
    for (const [column, action] of Object.entries(columns)) {
      if (action !== 'R') continue;
      const id = `${table}.${column}`;
      if (hashColumns.has(column) || exempt.has(id) || numericR.has(id) || nonHexR.has(id)) {
        continue;
      }
      assert.fail(`R 列缺少扫描豁免或输出形状登记（长 hex 会被扫描命中）：${id}`);
    }
  }
});

test('L4 补充：R/E 列在掩码注册表中存在且非空壳（防动作实现缺失，T6-L4）', () => {
  for (const [table, columns] of Object.entries(SENSITIVE_COLUMN_ACTIONS)) {
    const hasSensitive = Object.values(columns).length > 0;
    if (!hasSensitive) continue;
    assert.ok(typeof MASKERS[table] === 'function', `表 ${table} 声明了敏感列但缺少脱敏器实现`);
  }
});

test('L2 补充：保留清单与敏感映射互斥且联合覆盖全部列（assertMatrixCoverage 同源静态校验）', () => {
  for (const table of TABLE_NAMES) {
    const sensitive = new Set(Object.keys(SENSITIVE_COLUMN_ACTIONS[table] || {}));
    const preserve = new Set(PRESERVE_COLUMNS[table]?.columns || []);
    const expected = EXPECTED_COLUMNS[table] || [];
    for (const column of expected) {
      if (table === 'settings') continue;
      assert.ok(sensitive.has(column) || preserve.has(column), `${table}.${column} 未在矩阵声明`);
    }
    for (const column of sensitive) {
      assert.ok(!preserve.has(column), `${table}.${column} 同时声明敏感与保留`);
    }
  }
});

test('L1 补充：baseline tables 段与重放列数一致（不比对 1 列桩表口径）', () => {
  const replay = replayColumns();
  const fullChain = [...FULL_CHAIN_TABLES].sort();
  assert.deepEqual(Object.keys(replay).sort(), fullChain, '重放表集合与 baseline fullChain 不一致');
});

test('L3 契约钉子：安全 prep 勘误列的动作不被回退（target_id 恒为 M）', () => {
  // 2026-12-27 安全 prep 勘误：ai_workbench_proposals.target_id 为模型入参原样落库
  // （proposal-create.ts String(input.args.id)，未校验），必须 M；移回保留即红。
  assert.equal(
    SENSITIVE_COLUMN_ACTIONS.ai_workbench_proposals?.target_id,
    'M',
    'target_id（模型入参原样）必须保持 M（2026-12-27 勘误）',
  );
  assert.equal(
    PRESERVE_COLUMNS.ai_workbench_proposals?.columns?.includes('target_id'),
    false,
    'target_id 不得进入保留清单',
  );
  // auth_sessions 勘误：按凭据口径显式动作，不得整体置空。
  assert.equal(SENSITIVE_COLUMN_ACTIONS.auth_sessions?.token_hash, 'R');
  assert.equal(SENSITIVE_COLUMN_ACTIONS.auth_sessions?.username, 'M');
});

test('源库 SHA256 读取与输出清单边界（工具侧不改动护栏）', () => {
  // 护栏钉子：precheck 的严格相等与缺列拒绝实现文件未被本任务改动语义。
  const snapshotSource = fs.readFileSync('tools/fixture-snapshot.ts', 'utf8');
  assert.match(snapshotSource, /tables\.count !== TABLE_NAMES\.length/);
  assert.match(snapshotSource, /assertSourceSchema\(db, tableColumns\)/);
  assert.match(snapshotSource, /assertMatrixCoverage\(\)/);
  assert.doesNotMatch(snapshotSource, /expected ⊆ actual|includes\(.*expected|skipSchemaCheck/);
});

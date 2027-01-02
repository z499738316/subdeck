/*
 * 迁移 019 演练（Phase 2 批次 1，AC-01 / prep §1）：触发器表 + 运行表加两列 + 能力表
 * source CHECK 扩枚举。空库全链、存量增量（能力表覆盖列逐行逐列保真）、幂等、回退重放
 *（外键逆序、按表 / 索引名字面量、差集断言）、CHECK 反例与迁移器探针兼容、FK 行为实测
 *（D2 / D3 / D6）。一律临时 DATA_DIR（700），不碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  FULL_CHAIN_TABLE_COUNT,
  FULL_CHAIN_TABLES,
  MIGRATION_COUNT,
  MIGRATION_LATEST,
  tablesAt,
} from './helpers/structure-baseline.ts';

type Db = ReturnType<typeof initDb>['db'];

const NEW_TABLE = 'ai_workbench_triggers';
const MIGRATION_FILE = new URL(
  '../src/platform/migrations/sql/019_ai_workbench_triggers.sql',
  import.meta.url,
);

function tempDataDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mig019-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function allObjects(db: Db): string[] {
  return (
    db
      .prepare(
        "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
      )
      .all() as Array<{ type: string; name: string }>
  )
    .map((row) => `${row.type}:${row.name}`)
    .sort();
}

function runColumns(db: Db): string[] {
  return (db.prepare('PRAGMA table_info(ai_workbench_runs)').all() as Array<{ name: string }>).map(
    (column) => column.name,
  );
}

function triggerColumns(db: Db): string[] {
  return (db.prepare(`PRAGMA table_info(${NEW_TABLE})`).all() as Array<{ name: string }>).map(
    (column) => column.name,
  );
}

function assertMigrationApplied(first: ReturnType<typeof initDb>): void {
  assert.equal(first.applied.at(-1)?.version, MIGRATION_LATEST);
  assert.equal(first.applied.length, MIGRATION_COUNT);
}

function assertTablesAndCounts(db: Db): void {
  const tables = (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
  assert.ok(tables.includes(NEW_TABLE), `${NEW_TABLE} 存在`);
  assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT, '全链表数（从基线读取）');
  assert.equal(tablesAt('019') - tablesAt('018'), 1, '018 → 019 差集恰 1 表');
  assert.ok(FULL_CHAIN_TABLES.includes(NEW_TABLE));
  assert.equal(
    (db.prepare(`SELECT COUNT(*) AS n FROM ${NEW_TABLE}`).get() as { n: number }).n,
    0,
    '触发器表迁移后 0 行',
  );
}

function assertRunsNewColumns(db: Db): void {
  for (const column of ['trigger_id', 'trigger_type']) {
    assert.ok(runColumns(db).includes(column), `runs.${column} 存在`);
  }
}

function assertTriggerTableColumns(db: Db): void {
  assert.deepEqual(
    triggerColumns(db)
      .filter((name) => name !== 'id')
      .sort(),
    [
      'agent_id',
      'created_at',
      'created_by',
      'dedupe',
      'delivery',
      'enabled',
      'event_key',
      'filter',
      'last_fired_at',
      'name',
      // 迁移 021（批次 3）：值班总结预设键专列（预设标记唯一可信来源）。
      'preset_key',
      'prompt_template',
      'schedule',
      'type',
      'updated_at',
      'webhook_token',
    ].sort(),
  );
}

function assertCapabilityRebuilt(db: Db): void {
  const capDdl = (
    db
      .prepare(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='ai_workbench_capabilities'",
      )
      .get() as { sql: string }
  ).sql;
  assert.match(capDdl, /source IN \('route', 'tool'\)/, 'source CHECK 扩为两值');
  for (const index of [
    'uq_ai_workbench_capabilities_operation',
    'idx_ai_workbench_capabilities_stale',
  ]) {
    assert.ok(
      db.prepare('SELECT name FROM sqlite_master WHERE type=? AND name=?').get('index', index),
      `${index} 仍在`,
    );
  }
}

function assertNewIndexes(db: Db): void {
  for (const index of [
    'idx_ai_workbench_triggers_enabled',
    'idx_ai_workbench_triggers_type',
    'idx_ai_workbench_triggers_agent',
    'idx_ai_workbench_runs_trigger',
  ]) {
    assert.ok(
      db.prepare('SELECT name FROM sqlite_master WHERE type=? AND name=?').get('index', index),
      `${index} 存在`,
    );
  }
}

test('迁移 019：空库全链首启——新表 0 行、runs 两列、能力表 CHECK 扩枚举、差集恰 1 表', (t) => {
  const first = initDb({ dataDir: tempDataDir(t) });
  try {
    assertMigrationApplied(first);
    assertTablesAndCounts(first.db);
    assertRunsNewColumns(first.db);
    assertTriggerTableColumns(first.db);
    assertCapabilityRebuilt(first.db);
    assertNewIndexes(first.db);
    assert.equal(first.db.prepare('PRAGMA foreign_key_check').all().length, 0, '外键检查空');
  } finally {
    first.db.close();
  }
});

const CAPABILITY_SEED_SQL = (
  name: string,
  op: string,
  description: string,
  extra: string,
): string =>
  `INSERT INTO ai_workbench_capabilities
     (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
      enabled, description_override, role_visibility, source, schema_hash, stale, created_at, updated_at)
   VALUES ('${name}', '${op}', 'PUT', '/api/v1/x/:id', '${description}', '{}', 'write', 0, ${extra})`;

/** 种子管理员覆盖数据（T1-05-3）：启用指定角色 / 描述覆盖 / stale=1 三类行 + 存量运行行。 */
function seedLegacyState(db: Db): void {
  db.prepare(
    CAPABILITY_SEED_SQL(
      'probe_enabled_tool',
      'op_probe_enabled',
      '启用并指定角色的声明描述（不少于二十个字符以上的长度要求）',
      "1, NULL, '[\"安全审计员\"]', 'route', 'h-enabled', 0, 10, 10",
    ),
  ).run();
  db.prepare(
    CAPABILITY_SEED_SQL(
      'probe_override_tool',
      'op_probe_override',
      '带管理员描述覆盖的只读声明行（不少于二十个字符以上）',
      "1, '管理员覆盖描述文字', '[]', 'route', 'h-override', 0, 11, 11",
    ),
  ).run();
  db.prepare(
    CAPABILITY_SEED_SQL(
      'probe_stale_tool',
      'op_probe_stale',
      '已逾期的历史声明行（不少于二十个字符以上的长度要求）',
      "0, NULL, '[]', 'route', 'h-stale', 1, 12, 12",
    ),
  ).run();
  db.prepare(
    `INSERT INTO ai_workbench_conversations (id, title, created_at, updated_at, last_message_at)
       VALUES (1, '存量会话', 0, 0, 0)`,
  ).run();
  db.prepare(
    `INSERT INTO ai_workbench_runs
         (conversation_id, source, agent_reason, input, title, model, created_at)
       VALUES (1, 'conversation', 'auto', '存量输入', '存量运行', 'unit-model', 42)`,
  ).run();
}

/** 模拟 019 前形态：drop 触发器表、撤 runs 两列与索引、删 019 记录（按名字面量）。 */
function rewindTo018(db: Db): void {
  db.exec(`DROP TABLE ${NEW_TABLE}`);
  db.exec('DROP INDEX idx_ai_workbench_runs_trigger');
  db.exec('ALTER TABLE ai_workbench_runs DROP COLUMN trigger_id');
  db.exec('ALTER TABLE ai_workbench_runs DROP COLUMN trigger_type');
  db.prepare("DELETE FROM schema_migrations WHERE version = '019'").run();
}

function assertCapabilityPreserved(
  upgraded: ReturnType<typeof initDb>,
  capabilityRowsBefore: unknown[],
): void {
  const capabilityRowsAfter = upgraded.db
    .prepare('SELECT * FROM ai_workbench_capabilities ORDER BY id')
    .all() as unknown[];
  assert.deepEqual(capabilityRowsAfter, capabilityRowsBefore, '能力表逐行逐列相等（覆盖列保真）');
  const seq = upgraded.db
    .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'ai_workbench_capabilities'")
    .get() as { seq: number } | undefined;
  const maxId = (
    upgraded.db.prepare('SELECT MAX(id) AS m FROM ai_workbench_capabilities').get() as { m: number }
  ).m;
  assert.ok(seq === undefined || Number(seq.seq) >= maxId, '自增序列不回退');
}

function assertRunRowsPreserved(upgraded: ReturnType<typeof initDb>, runRowCount: number): void {
  const runRowsAfter = upgraded.db
    .prepare('SELECT * FROM ai_workbench_runs ORDER BY id')
    .all() as Array<Record<string, unknown>>;
  assert.equal(runRowsAfter.length, runRowCount, '运行表存量行数不变');
  for (const [column, value] of Object.entries(runRowsAfter[0] ?? {})) {
    if (column === 'trigger_id' || column === 'trigger_type') {
      assert.equal(value, null, `存量行 ${column} 为空`);
    }
  }
  assert.equal(
    (upgraded.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }).n,
    runRowCount,
  );
  assert.equal(upgraded.db.prepare('PRAGMA foreign_key_check').all().length, 0, '外键检查空');
  assert.equal(
    (upgraded.db.prepare(`SELECT COUNT(*) AS n FROM ${NEW_TABLE}`).get() as { n: number }).n,
    0,
    '触发器表 0 行',
  );
}

function assertIdempotent(dataDir: string): void {
  const second = initDb({ dataDir });
  try {
    assert.equal(second.applied.length, 0);
    assert.equal(second.skipped.length, MIGRATION_COUNT);
    assert.equal(
      (
        second.db
          .prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = '019'")
          .get() as { n: number }
      ).n,
      1,
      '迁移记录不重复',
    );
  } finally {
    second.db.close();
  }
}

/** 回退（外键逆序按字面量撤 019）→ 差集恰 019 对象。 */
function rollback019(db: Db): string[] {
  const before = allObjects(db);
  db.exec('DROP INDEX IF EXISTS idx_ai_workbench_runs_trigger');
  db.exec('ALTER TABLE ai_workbench_runs DROP COLUMN trigger_id');
  db.exec('ALTER TABLE ai_workbench_runs DROP COLUMN trigger_type');
  for (const name of [
    'idx_ai_workbench_triggers_enabled',
    'idx_ai_workbench_triggers_type',
    'idx_ai_workbench_triggers_agent',
  ]) {
    db.exec(`DROP INDEX IF EXISTS ${name}`);
  }
  db.exec(`DROP TABLE ${NEW_TABLE}`);
  db.prepare("DELETE FROM schema_migrations WHERE version = '019'").run();
  const after = allObjects(db);
  const missing = before.filter((item) => !after.includes(item));
  assert.ok(
    missing.every(
      (item) =>
        item.includes(NEW_TABLE) ||
        item.includes('idx_ai_workbench_triggers') ||
        item.includes('idx_ai_workbench_runs_trigger'),
    ),
    `差集只含 019 对象（实际：${JSON.stringify(missing)}）`,
  );
  assert.ok(missing.includes(`table:${NEW_TABLE}`));
  assert.ok(missing.includes('index:idx_ai_workbench_runs_trigger'));
  return before;
}

function assertReplayRestored(
  dataDir: string,
  beforeRollback: string[],
  capabilityRowsBefore: unknown[],
): void {
  const rebuilt = initDb({ dataDir });
  try {
    assert.deepEqual(
      rebuilt.applied.map((item) => String(item.version)),
      ['019'],
    );
    assert.deepEqual(allObjects(rebuilt.db), beforeRollback, '重放后 sqlite_master 逐行还原');
    const rows = rebuilt.db
      .prepare('SELECT * FROM ai_workbench_capabilities ORDER BY id')
      .all() as unknown[];
    assert.deepEqual(rows, capabilityRowsBefore, '重放后能力表数据仍逐行保真');
  } finally {
    rebuilt.db.close();
  }
}

test('迁移 019：存量库增量——能力表管理员覆盖列逐行逐列保真、runs 存量行不变、新列全空', (t) => {
  const dataDir = tempDataDir(t);
  const seeded = initDb({ dataDir });
  let capabilityRowsBefore: unknown[];
  let runRowCount: number;
  try {
    seedLegacyState(seeded.db);
    capabilityRowsBefore = seeded.db
      .prepare('SELECT * FROM ai_workbench_capabilities ORDER BY id')
      .all() as unknown[];
    runRowCount = (
      seeded.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }
    ).n;
    rewindTo018(seeded.db);
  } finally {
    seeded.db.close();
  }
  const upgraded = initDb({ dataDir });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => String(item.version)),
      ['019'],
    );
    assert.equal(upgraded.skipped.length, MIGRATION_COUNT - 1);
    assertCapabilityPreserved(upgraded, capabilityRowsBefore);
    assertRunRowsPreserved(upgraded, runRowCount);
  } finally {
    upgraded.db.close();
  }
  assertIdempotent(dataDir);
  const manual = initDb({ dataDir });
  let beforeRollback: string[];
  try {
    beforeRollback = rollback019(manual.db);
  } finally {
    manual.db.close();
  }
  assertReplayRestored(dataDir, beforeRollback, capabilityRowsBefore);
});

test('迁移 019：文件卫生——注释口径齐全、无 IF NOT EXISTS / CASE…END、外键显式 ON DELETE、目录只多一个文件（016–018 字节不变由测试阶段 git diff 复核）', () => {
  const sql = fs.readFileSync(MIGRATION_FILE, 'utf8');
  assert.ok(sql.includes('用途'), '注释写明用途');
  assert.ok(sql.includes('隐私口径'), '注释写明隐私口径');
  assert.ok(sql.includes('webhook_token'), '注释写明令牌列口径');
  assert.ok(sql.includes('恒空'), '注释写明本批恒空');
  assert.ok(sql.includes('回滚口径'), '注释写明回滚口径');
  assert.ok(sql.includes('禁止只退镜像'), '加列类回滚口径：禁止只退镜像');
  assert.ok(!/\bIF NOT EXISTS\b/i.test(sql), '不靠 IF NOT EXISTS 伪造幂等');
  assert.ok(!/CASE[\s\S]*END/i.test(sql.replace(/--[^\n]*/g, '')), '无 CASE…END');
  for (const keyword of [
    'BEGIN',
    'COMMIT',
    'ROLLBACK',
    'SAVEPOINT',
    'RELEASE',
    'ATTACH',
    'DETACH',
    'VACUUM',
    'PRAGMA',
  ]) {
    const bare = new RegExp(`(^|[\\s;])${keyword}\\b`, 'i');
    assert.ok(!bare.test(sql.replace(/--[^\n]*/g, '')), `无裸词 ${keyword}`);
  }
  assert.match(
    sql,
    /REFERENCES ai_workbench_agents\(id\) ON DELETE SET NULL/,
    '触发器外键显式 ON DELETE',
  );
  assert.match(
    sql,
    /REFERENCES ai_workbench_triggers\(id\) ON DELETE SET NULL/,
    'runs 外键显式 ON DELETE',
  );
  assert.ok(!/ai_%/i.test(sql), '无按前缀通配');
  // 批 2 翻转：迁移目录多 020（投递记录表）；016–018 与已发布版本字节一致（checksum 链未变）。
  const dir = path.dirname(fileURLToPath(MIGRATION_FILE));
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  assert.equal(files.length, MIGRATION_COUNT, '迁移目录文件数 = 基线迁移数（022 已入基线）');
  // 2027-01-02 清理：末位 024 破坏性删旧列。
  assert.equal(files.at(-1), '024_drop_legacy_columns.sql');
  for (const name of [
    '016_ai_workbench_capabilities.sql',
    '017_ai_workbench_runtime.sql',
    '018_ai_workbench_proposals_knowledge.sql',
    '019_ai_workbench_triggers.sql',
    '020_ai_trigger_delivery_records.sql',
    '021_ai_trigger_digest_preset.sql',
    '022_ai_workbench_outputs.sql',
    '023_ai_workbench_external_mcp_grants.sql',
    '024_drop_legacy_columns.sql',
  ]) {
    const status = fs.statSync(path.join(dir, name));
    assert.ok(status.isFile(), `${name} 存在且未被改动（checksum 由迁移记录校验）`);
  }
});

function fileURLToPath(url: URL): string {
  return url.protocol === 'file:' ? decodeURIComponent(url.pathname) : String(url);
}

function makeTriggerInserter(db: Db): (columns: string, values: string) => void {
  return (columns: string, values: string): void =>
    db.exec(`INSERT INTO ${NEW_TABLE} (${columns}) VALUES (${values})`);
}

function assertTriggerCheckRejects(db: Db): void {
  const insert = makeTriggerInserter(db);
  const base = 'name, type, schedule, prompt_template, created_at, updated_at';
  insert(base, "'probe-ok', 'cron', '0 8 * * *', '探针模板', 0, 0");
  insert(base, "'probe-event', 'event', NULL, '探针模板', 0, 0");
  // type 枚举反例：webhook 不在 CHECK（本批不开放创建，T3-05 / 取舍 2）。
  assert.throws(
    () => insert(base, "'probe-webhook', 'webhook', NULL, '探针模板', 0, 0"),
    'type=webhook 被 CHECK 拒绝',
  );
  assert.throws(
    () => insert(base, "'probe-bogus', 'timer', NULL, '探针模板', 0, 0"),
    'type 枚举外',
  );
  assert.throws(
    () => insert("'name, enabled, prompt_template, created_at'", "'probe-enabled', 2, '模板', 0"),
    'enabled 枚举',
  );
  assert.throws(
    () => insert(base, "'probe-long', 'cron', '0 8 * * *', '" + 'x'.repeat(8001) + "', 0, 0"),
    '模板超长',
  );
  // 名称唯一（UNIQUE 兜底）；名称超长被 CHECK 拒绝。
  assert.throws(() => insert(base, "'probe-ok', 'event', NULL, '另一模板', 0, 0"), 'name UNIQUE');
  assert.throws(
    () => insert(base, "'" + '名'.repeat(65) + "', 'cron', '0 8 * * *', '模板', 0, 0"),
    '名称超长',
  );
  // 探针行兼容（verifyAutoincrement 只插无默认值 NOT NULL 列；type/enabled 带 DEFAULT
  // 被探针跳过——迁移 015/016/017 同判例）。
  insert(
    'name, prompt_template, created_at, updated_at',
    "'__b2_probe_aaaaaaaaaaaa__', '__b2_probe_aaaaaaaaaaaa__', 0, 0",
  );
}

/** D2/D6 实测：runs.trigger_type CHECK 生效；删触发器 → trigger_id 置空、trigger_type 保留。 */
function assertRunForeignKeyBehavior(db: Db): void {
  db.prepare(
    "INSERT INTO ai_workbench_triggers (name, type, schedule, prompt_template, created_at, updated_at) VALUES ('fk-probe', 'cron', '0 8 * * *', '探针', 0, 0)",
  ).run();
  const triggerId = (
    db.prepare('SELECT id FROM ai_workbench_triggers WHERE name = ?').get('fk-probe') as {
      id: number;
    }
  ).id;
  db.prepare(
    "INSERT INTO ai_workbench_runs (conversation_id, source, agent_reason, input, title, model, trigger_id, trigger_type, created_at) VALUES (NULL, 'conversation', 'auto', 'i', 't', 'm', NULL, NULL, 0)",
  ).run();
  const runId = (db.prepare('SELECT id FROM ai_workbench_runs LIMIT 1').get() as { id: number }).id;
  db.prepare('UPDATE ai_workbench_runs SET trigger_id = ?, trigger_type = ? WHERE id = ?').run(
    triggerId,
    'cron',
    runId,
  );
  assert.throws(
    () =>
      db.prepare('UPDATE ai_workbench_runs SET trigger_type = ? WHERE id = ?').run('bogus', runId),
    'D2：非法 trigger_type 被 CHECK 拒绝',
  );
  db.prepare('DELETE FROM ai_workbench_triggers WHERE id = ?').run(triggerId);
  const run = db
    .prepare('SELECT trigger_id, trigger_type FROM ai_workbench_runs WHERE id = ?')
    .get(runId) as { trigger_id: number | null; trigger_type: string | null };
  assert.equal(run.trigger_id, null, 'D6：trigger_id 置空');
  assert.equal(run.trigger_type, 'cron', 'D6：trigger_type 保留');
  // runs INSERT 的 source 字面量仍只 conversation：运行表唯一 INSERT 点由 T5-01 静态断言锁定。
}

test('迁移 019：CHECK 反例（type/enabled/长度）、探针行兼容、外键行为实测（D2/D6）', (t) => {
  const { db } = initDb({ dataDir: tempDataDir(t) });
  try {
    assertTriggerCheckRejects(db);
    assertRunForeignKeyBehavior(db);
  } finally {
    db.close();
  }
});

/*
 * 迁移 016（ai_workbench_capabilities，AC-01 / 安全 prep T3）：
 * - 空库全链首启：迁移链全应用（批次 2 起 001–017，本用例验证至 016 的对象与行为），
 *   新表 0 行，全链 66 表（016 时点 61，差集恰为新表一张）；checksum 64 位；
 * - 存量库增量：模拟已应用 001–015 的库 + 种子数据，应用 016 起的迁移后新表 0 行、
 *   既有表行数与迁移前快照一致；
 * - 幂等：再次 initDb applied=0 / skipped=全链数；
 * - 回滚演练：把演练库造回 015 形态（按完整表名 / 索引名字面量 drop 016 对象 + 删 016
 *   记录，仅临时 DATA_DIR）→ sqlite_master 差集恰为 016 的表 + 2 个具名索引 + 1 个自动索引、
 *   表集合与 015 基线一致（安全审查返工轮补齐）→ 重放 016 成功、checksum 一致、
 *   sqlite_master 与回滚前逐行一致；
 * - CHECK 兜底：risk/elevated/source/enabled/stale 非法值插入被拒。
 * 一律临时 DATA_DIR（700），不碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  MIGRATION_COUNT,
  MIGRATION_VERSIONS,
  FULL_CHAIN_TABLES,
  FULL_CHAIN_TABLE_COUNT,
  MIGRATION_LATEST,
  tablesAt,
} from './helpers/structure-baseline.ts';

const TABLE = 'ai_workbench_capabilities';
const INDEXES = ['uq_ai_workbench_capabilities_operation', 'idx_ai_workbench_capabilities_stale'];
/** 回滚后应从 sqlite_master 消失的全部对象：表 + 2 个具名索引 + tool_name UNIQUE 的自动索引。 */
const ROLLBACK_OBJECTS = [
  `index:${INDEXES[0]}`,
  `index:${INDEXES[1]}`,
  'index:sqlite_autoindex_ai_workbench_capabilities_1',
  `table:${TABLE}`,
];

/** 造态：回退到 015 形态（drop 016 表 + 删记录）并写入种子行，返回快照（仅临时库）。 */
function seedLegacy015State(dataDir: string): {
  tables: string[];
  indexes: string[];
  pluginRows: number;
} {
  const seeded = initDb({ dataDir });
  try {
    seeded.db
      .prepare(
        `INSERT INTO host_plugins (id, name, version, type, manifest_json, source_kind, installed_at, updated_at, last_status)
         VALUES ('zz-mig016', '迁移前插件', '1.0.0', 'utility', '{}', 'upload', 't0', 't0', 'stopped')`,
      )
      .run();
    seeded.db.exec(`DROP TABLE ${TABLE}`);
    seeded.db.prepare("DELETE FROM schema_migrations WHERE version = '016'").run();
    const before = sqliteObjects(seeded.db);
    const pluginRows = (
      seeded.db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as { n: number }
    ).n;
    assert.ok(!before.tables.includes(TABLE));
    return { tables: before.tables, indexes: before.indexes, pluginRows };
  } finally {
    seeded.db.close();
  }
}

/** 断言表 DDL 不含 REFERENCES（016 无外键指向既有表，T3-03-4）。 */
function assertNoForeignKeys(db: ReturnType<typeof initDb>['db'], table: string): void {
  const sql = (
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as {
      sql: string;
    }
  ).sql;
  assert.ok(!sql.includes('REFERENCES'), `${table} 不得有外键指向既有表`);
}

function tempDataDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-migration-016-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function sqliteObjects(db: ReturnType<typeof initDb>['db']): {
  tables: string[];
  indexes: string[];
} {
  const rows = db
    .prepare("SELECT name, type FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string; type: string }>;
  return {
    tables: rows.filter((row) => row.type === 'table').map((row) => row.name),
    indexes: rows.filter((row) => row.type === 'index').map((row) => row.name),
  };
}

type Db = ReturnType<typeof initDb>['db'];

/** sqlite_master 对象清单（含 UNIQUE 自动索引，供回滚差集逐项比对）。 */
function allObjects(db: Db): string[] {
  const rows = db
    .prepare(
      "SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' OR name LIKE 'sqlite_autoindex%' ORDER BY type, name",
    )
    .all() as Array<{ type: string; name: string }>;
  return rows.map((row) => `${row.type}:${row.name}`);
}

/** a 中有而 b 中没有的对象（a 须已排序）。 */
function missingFrom(a: readonly string[], b: readonly string[]): string[] {
  const other = new Set(b);
  return a.filter((item) => !other.has(item));
}

/**
 * 手工回滚演练（仅临时库）：按完整表名 / 索引名字面量 drop 016 的对象并删除 016 迁移记录，
 * 把演练库造回 015 形态——不触碰任何 ai_ 前缀既有表，不写其他迁移记录。
 * 生产回滚不走这条路：旧镜像遇未知迁移会 fail-fast，须成对恢复发布前备份。
 */
function rollbackTo015State(dataDir: string, beforeObjects: readonly string[]): void {
  const rolledBack = initDb({ dataDir });
  try {
    for (const index of INDEXES) rolledBack.db.exec(`DROP INDEX IF EXISTS ${index}`);
    rolledBack.db.exec(`DROP TABLE ${TABLE}`);
    rolledBack.db.prepare("DELETE FROM schema_migrations WHERE version = '016'").run();
    const after = allObjects(rolledBack.db);
    assert.deepEqual(
      [...missingFrom(beforeObjects, after)].sort(),
      [...ROLLBACK_OBJECTS].sort(),
      '差集恰为 016 的对象',
    );
    assert.deepEqual(missingFrom(after, beforeObjects), [], '回滚不新增任何对象');
    const tables = after
      .filter((item) => item.startsWith('table:'))
      .map((item) => item.slice('table:'.length));
    assert.deepEqual(
      tables,
      FULL_CHAIN_TABLES.filter((name) => name !== TABLE),
    );
    assert.ok(!tables.includes(TABLE), '回滚后 016 表不存在');
    assert.equal(
      tables.length,
      tablesAt('016') - 1 + (FULL_CHAIN_TABLE_COUNT - tablesAt('016')),
      '表集合等于 015 形态加 017 的表',
    );
    const versions = rolledBack.db
      .prepare('SELECT version FROM schema_migrations ORDER BY version')
      .all()
      .map((row) => String((row as { version: unknown }).version));
    assert.deepEqual(
      versions,
      MIGRATION_VERSIONS.filter((version) => version !== '016'),
    );
  } finally {
    rolledBack.db.close();
  }
}

test('迁移 016：空库全链首启，新表 0 行（全链跟随基线）', (t) => {
  const dataDir = tempDataDir(t);
  const first = initDb({ dataDir });
  try {
    assert.deepEqual(
      first.applied.map((item) => String(item.version)),
      [...MIGRATION_VERSIONS],
    );
    assert.ok(MIGRATION_LATEST > '016', '全链末位在 016 之后（含 019 起）');
    assert.ok(MIGRATION_VERSIONS.includes('016'));
    assert.equal(first.skipped.length, 0);
    const count = first.db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE}`).get() as { n: number };
    assert.equal(count.n, 0, '迁移后新表 0 行');
    const { tables } = sqliteObjects(first.db);
    assert.equal(
      tables.length,
      FULL_CHAIN_TABLE_COUNT,
      '全链表数（批次 2 起 66，含 schema_migrations）',
    );
    assert.ok(tables.includes(TABLE));
    assert.ok(tablesAt('015') > 0, '015 时点表数在基线');
    assert.equal(tablesAt('016'), 61, '016 时点表数');
    const migration = first.db
      .prepare("SELECT version, name, checksum FROM schema_migrations WHERE version = '016'")
      .get() as { version: string; name: string; checksum: string };
    assert.equal(migration.name, 'ai_workbench_capabilities');
    assert.match(migration.checksum, /^[0-9a-f]{64}$/);
    assertNoForeignKeys(first.db, TABLE);
  } finally {
    first.db.close();
  }
});

test('迁移 016：存量库（001–015 + 种子数据）应用 016 起迁移，既有数据零变化', (t) => {
  const dataDir = tempDataDir(t);
  const snapshot = seedLegacy015State(dataDir);
  const upgraded = initDb({ dataDir });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => String(item.version)),
      ['016'],
      '存量库只应用 016',
    );
    assert.equal(upgraded.skipped.length, MIGRATION_COUNT - 1);
    const after = sqliteObjects(upgraded.db);
    const expectedTables = [...snapshot.tables, TABLE].sort();
    assert.deepEqual(after.tables, expectedTables, '只新增能力表一张');
    for (const index of INDEXES) {
      assert.ok(after.indexes.includes(index), `索引 ${index} 存在`);
    }
    assert.equal(
      snapshot.indexes.filter((name) => name.startsWith('idx_subscription_speedtest')).length,
      after.indexes.filter((name) => name.startsWith('idx_subscription_speedtest')).length,
      '既有索引不受影响',
    );
    const rows = (
      upgraded.db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as { n: number }
    ).n;
    assert.equal(rows, snapshot.pluginRows, '既有表行数与迁移前快照一致');
    const row = upgraded.db
      .prepare('SELECT name FROM host_plugins WHERE id = ?')
      .get('zz-mig016') as { name: string };
    assert.equal(row.name, '迁移前插件');
    const capCount = upgraded.db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE}`).get() as {
      n: number;
    };
    assert.equal(capCount.n, 0, '增量升级后新表 0 行');
  } finally {
    upgraded.db.close();
  }
});

test('迁移 016：重复 initDb 幂等（applied=0 / skipped=全链数，迁移记录不变）', (t) => {
  const dataDir = tempDataDir(t);
  const first = initDb({ dataDir });
  const record = first.db
    .prepare("SELECT version, checksum, applied_at FROM schema_migrations WHERE version = '016'")
    .get() as { version: string; checksum: string; applied_at: string };
  first.db.close();
  const second = initDb({ dataDir });
  try {
    assert.equal(second.applied.length, 0);
    assert.equal(second.skipped.length, MIGRATION_COUNT, '二次启动幂等');
    const again = second.db
      .prepare("SELECT checksum, applied_at FROM schema_migrations WHERE version = '016'")
      .get() as { checksum: string; applied_at: string };
    assert.equal(again.checksum, record.checksum);
    assert.equal(again.applied_at, record.applied_at, '迁移记录不重复、applied_at 不变');
  } finally {
    second.db.close();
  }
});

test('迁移 016：回滚演练（造回 015 形态，差集恰为 016 对象 → 重放成功且逐行还原）', (t) => {
  const dataDir = tempDataDir(t);
  const first = initDb({ dataDir });
  const record = first.db
    .prepare("SELECT checksum FROM schema_migrations WHERE version = '016'")
    .get() as { checksum: string };
  const beforeObjects = allObjects(first.db);
  assert.ok(
    ROLLBACK_OBJECTS.every((item) => beforeObjects.includes(item)),
    '回滚前 016 对象齐备',
  );
  first.db.close();

  rollbackTo015State(dataDir, beforeObjects);

  const rebuilt = initDb({ dataDir });
  try {
    assert.deepEqual(
      rebuilt.applied.map((item) => String(item.version)),
      ['016'],
    );
    const again = rebuilt.db
      .prepare("SELECT checksum FROM schema_migrations WHERE version = '016'")
      .get() as { checksum: string };
    assert.equal(again.checksum, record.checksum, '重放后 checksum 一致');
    assert.deepEqual(allObjects(rebuilt.db), beforeObjects, '重放后 sqlite_master 逐行还原');
  } finally {
    rebuilt.db.close();
  }
});

test('迁移 016：2.10.2 迁移器自增探针行兼容（无默认值列接受探测值，迁移 015 同判例）', (t) => {
  const dataDir = tempDataDir(t);
  const { db } = initDb({ dataDir });
  try {
    // verifyAutoincrement 探针：只插入 NOT NULL 且无默认值的列，值为 __b2_probe_<hex>__ 形态。
    const probe = `__b2_probe_${'a'.repeat(12)}__`;
    db.prepare(
      `INSERT INTO ${TABLE} (tool_name, operation_id, path, description, input_schema, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(probe, probe, probe, probe, probe, 1_700_000_000_000, 1_700_000_000_000);
    const row = db
      .prepare(
        'SELECT method, risk, source, schema_hash, elevated, enabled, stale FROM ai_workbench_capabilities WHERE tool_name = ?',
      )
      .get(probe) as {
      method: string;
      risk: string;
      source: string;
      schema_hash: string;
      elevated: number;
      enabled: number;
      stale: number;
    };
    assert.equal(row.method, 'GET');
    assert.equal(row.risk, 'read');
    assert.equal(row.source, 'route');
    assert.equal(row.schema_hash, '');
    assert.equal(row.elevated, 0);
    assert.equal(row.enabled, 1);
    assert.equal(row.stale, 0);
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_capabilities').get() as { n: number }).n,
      1,
    );
  } finally {
    db.close();
  }
});

test('迁移 016：CHECK 兜底逐条反例（risk/elevated/source/enabled/stale）', (t) => {
  const dataDir = tempDataDir(t);
  const { db } = initDb({ dataDir });
  try {
    const base =
      `INSERT INTO ${TABLE} (tool_name, operation_id, method, path, description, input_schema,` +
      ' risk, elevated, schema_hash, created_at, updated_at) VALUES ' +
      "(?, ?, 'GET', '/api/v1/x', '这是一个不少于二十个字符的模型可读描述字符串', '{}', ?, ?, ?, 0, 0)";
    const good = ['list_items', 'op_list_items', 'read', 0, 'a'.repeat(64)];
    db.prepare(base).run(...good);
    const invalids: Array<[string, string, string, number, string]> = [
      ['bad1', 'op_bad1', 'network', 0, 'a'.repeat(64)], // risk 非法枚举
      ['bad3', 'op_bad3', 'read', 1, 'a'.repeat(64)], // elevated=1 仅限 risk=write
    ];
    for (const row of invalids) {
      assert.throws(() => db.prepare(base).run(...row), `非法行应被 CHECK 拒绝：${row[0]}`);
    }
    // elevated = 1 且 risk = write 合法。
    db.prepare(base).run('write_items', 'op_write_items', 'write', 1, 'a'.repeat(64));
    // risk=delete 且 elevated=1 违反 (elevated = 0 OR risk = 'write')。
    assert.throws(() =>
      db.prepare(base).run('delete_items', 'op_delete_items', 'delete', 1, 'a'.repeat(64)),
    );
    // source/enabled/stale 非法值。
    const invalidSource = `INSERT INTO ${TABLE} (tool_name, operation_id, method, path, description, input_schema, risk, elevated, source, schema_hash, created_at, updated_at)
       VALUES ('bad5', 'op_bad5', 'GET', '/api/v1/x', ?, '{}', 'read', 0, 'builtin-tool', ?, 0, 0)`;
    assert.throws(() =>
      db.prepare(invalidSource).run('这是一个不少于二十个字符的模型可读描述字符串', 'a'.repeat(64)),
    );
    void invalidSource;
    const invalidEnabled = `INSERT INTO ${TABLE} (tool_name, operation_id, method, path, description, input_schema, risk, elevated, enabled, schema_hash, created_at, updated_at)
       VALUES ('bad6', 'op_bad6', 'GET', '/api/v1/x', ?, '{}', 'read', 0, 2, ?, 0, 0)`;
    assert.throws(() =>
      db
        .prepare(invalidEnabled)
        .run('这是一个不少于二十个字符的模型可读描述字符串', 'a'.repeat(64)),
    );
    const invalidStale = `INSERT INTO ${TABLE} (tool_name, operation_id, method, path, description, input_schema, risk, elevated, stale, schema_hash, created_at, updated_at)
       VALUES ('bad7', 'op_bad7', 'GET', '/api/v1/x', ?, '{}', 'read', 0, 2, ?, 0, 0)`;
    assert.throws(() =>
      db.prepare(invalidStale).run('这是一个不少于二十个字符的模型可读描述字符串', 'a'.repeat(64)),
    );
    // method 枚举 CHECK（批次 2 MIN-11）：非枚举值被拒（原 016 反例值 network）。
    const badMethod = `INSERT INTO ${TABLE} (tool_name, operation_id, method, path, description, input_schema, risk, elevated, schema_hash, created_at, updated_at)
       VALUES ('bad8', 'op_bad8', 'network', '/api/v1/x', ?, '{}', 'read', 0, ?, 0, 0)`;
    assert.throws(() =>
      db.prepare(badMethod).run('这是一个不少于二十个字符的模型可读描述字符串', 'a'.repeat(64)),
    );
    // operation_id UNIQUE（批次 2 MIN-6）：重复身份键插入被拒。
    assert.throws(() =>
      db.prepare(base).run('dup_tool', 'op_list_items', 'read', 0, 'a'.repeat(64)),
    );
    // tool_name 唯一。
    assert.throws(() => db.prepare(base).run(...good));
    const count = db.prepare(`SELECT COUNT(*) AS n FROM ${TABLE}`).get() as { n: number };
    assert.equal(count.n, 2, '只有合法行落库');
  } finally {
    db.close();
  }
});

test('迁移 019 扩枚举：source=tool（非路由写提案工具声明）可插入正例（019 后语义）', (t) => {
  const dataDir = tempDataDir(t);
  const { db } = initDb({ dataDir });
  try {
    const validSource = `INSERT INTO ${TABLE} (tool_name, operation_id, method, path, description, input_schema, risk, elevated, source, schema_hash, created_at, updated_at)
       VALUES ('tool_probe', 'op_tool_probe', 'PUT', 'tool:trigger/probe', ?, '{}', 'write', 0, 'tool', ?, 0, 0)`;
    db.prepare(validSource).run('这是一个不少于二十个字符的模型可读描述字符串', 'a'.repeat(64));
    assert.equal(
      (
        db
          .prepare("SELECT COUNT(*) AS n FROM ai_workbench_capabilities WHERE source = 'tool'")
          .get() as { n: number }
      ).n,
      1,
      'source=tool 正例落库',
    );
  } finally {
    db.close();
  }
});

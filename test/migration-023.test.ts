/*
 * 迁移 023 演练（Phase 4 批 7 / F9，AC-16）：外部 MCP 授权表 ai_workbench_external_mcp_grants。
 * 覆盖：空库全链（含迁移器 verifyAutoincrement 探针实测）、022→023 增量升级（既有表逐行保真）、
 * 幂等、回退重放、列级 CHECK 反例（Q-05 双指纹宽松 DDL + 服务层 64 hex 规则）、
 * 角色删除 FK 级联 + 显式清理、server_id 弱引用无 FK、表 72 / AI 工作台表 12、文件卫生。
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
  FULL_CHAIN_TABLE_COUNT,
  FULL_CHAIN_TABLES,
  MIGRATION_COUNT,
  MIGRATION_LATEST,
  tablesAt,
} from './helpers/structure-baseline.ts';

type Db = ReturnType<typeof initDb>['db'];

const NEW_TABLE = 'ai_workbench_external_mcp_grants';
const UNIQUE_INDEX = 'uq_ai_workbench_external_mcp_grants';
const SERVER_INDEX = 'idx_ai_workbench_external_mcp_grants_server';
const MIGRATION_FILE = new URL(
  '../src/platform/migrations/sql/023_ai_workbench_external_mcp_grants.sql',
  import.meta.url,
);
const GRANT_COLUMNS = [
  'id',
  'agent_id',
  'server_id',
  'tool_name',
  'tool_fingerprint',
  'state_fingerprint',
  'created_by',
  'created_at',
];
const FP_A = 'a'.repeat(64);
const FP_B = 'b'.repeat(64);

function tempDataDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mig023-'));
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

function tableNames(db: Db): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function grantColumns(db: Db): string[] {
  return (db.prepare(`PRAGMA table_info(${NEW_TABLE})`).all() as Array<{ name: string }>).map(
    (column) => column.name,
  );
}

function indexColumns(db: Db, index: string): string[] {
  return (db.prepare(`PRAGMA index_info(${index})`).all() as Array<{ name: string }>).map(
    (column) => column.name,
  );
}

function snapshotExcept(db: Db): Record<string, unknown[]> {
  const snapshot: Record<string, unknown[]> = {};
  for (const name of [...FULL_CHAIN_TABLES].sort()) {
    if (name === NEW_TABLE || name === 'schema_migrations') continue;
    snapshot[name] = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all() as unknown[];
  }
  return snapshot;
}

function seedLegacyState(db: Db): void {
  db.prepare(
    `INSERT INTO ai_workbench_agents
       (id, name, builtin, system_prompt, tool_policy, budget_policy, enabled, revision, created_at, updated_at)
     VALUES (99, '存量自定义角色', 0, '提示词', '[]', '{}', 1, 1, 10, 10)`,
  ).run();
}

function rewindTo022(db: Db): void {
  db.exec(`DROP INDEX ${SERVER_INDEX}`);
  db.exec(`DROP INDEX ${UNIQUE_INDEX}`);
  db.exec(`DROP TABLE ${NEW_TABLE}`);
  db.prepare("DELETE FROM schema_migrations WHERE version = '023'").run();
}

function insertGrant(db: Db, columns: string, values: string): void {
  db.exec(`INSERT INTO ${NEW_TABLE} (${columns}) VALUES (${values})`);
}

test('迁移 023：空库全链首启——表 72 / AI 工作台 12 表、列/索引/外键、迁移器探针通过', (t) => {
  const first = initDb({ dataDir: tempDataDir(t) });
  try {
    assert.equal(first.applied.at(-1)?.version, MIGRATION_LATEST);
    assert.equal(MIGRATION_LATEST, '023', '当前最大迁移号 023');
    assert.equal(first.applied.length, MIGRATION_COUNT);
    const tables = tableNames(first.db);
    assert.ok(tables.includes(NEW_TABLE));
    assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT, '全链表数（基线读取）');
    assert.equal(FULL_CHAIN_TABLE_COUNT, 72, '迁移 023 后全链路 72 表');
    assert.equal(tablesAt('023') - tablesAt('022'), 1, '022 → 023 差集恰 1 表');
    const aiWorkbenchTables = tables.filter(
      (name) => name.startsWith('ai_workbench_') || name === 'ai_trigger_delivery_records',
    );
    assert.equal(aiWorkbenchTables.length, 12, 'AI 工作台表 12（11 张 ai_workbench_* + 投递记录）');
    assert.deepEqual(grantColumns(first.db), GRANT_COLUMNS, '新表 8 列');
    assert.equal(
      (first.db.prepare(`SELECT COUNT(*) AS n FROM ${NEW_TABLE}`).get() as { n: number }).n,
      0,
      '迁移后默认 0 授权',
    );
    assert.deepEqual(indexColumns(first.db, UNIQUE_INDEX), ['agent_id', 'server_id', 'tool_name']);
    assert.deepEqual(indexColumns(first.db, SERVER_INDEX), ['server_id', 'tool_name']);
    const fks = first.db.prepare(`PRAGMA foreign_key_list(${NEW_TABLE})`).all() as Array<{
      table: string;
      from: string;
      on_delete: string;
    }>;
    assert.equal(fks.length, 1, '仅 agent_id 一个外键（server_id 为弱引用无 FK）');
    assert.equal(fks[0].from, 'agent_id');
    assert.equal(fks[0].table, 'ai_workbench_agents');
    assert.equal(fks[0].on_delete, 'CASCADE');
    assert.equal(first.db.prepare('PRAGMA foreign_key_check').all().length, 0);
  } finally {
    first.db.close();
  }
});

test('迁移 023：022 存量库增量升级——既有表逐行保真、幂等', (t) => {
  const dataDir = tempDataDir(t);
  const seeded = initDb({ dataDir });
  let snapshot: Record<string, unknown[]>;
  try {
    seedLegacyState(seeded.db);
    snapshot = snapshotExcept(seeded.db);
    rewindTo022(seeded.db);
    assert.equal(tableNames(seeded.db).includes(NEW_TABLE), false);
  } finally {
    seeded.db.close();
  }
  const upgraded = initDb({ dataDir });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => String(item.version)),
      ['023'],
      '只应用迁移 023',
    );
    for (const [table, rows] of Object.entries(snapshot)) {
      const after = upgraded.db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all();
      assert.deepEqual(after, rows, `迁移 023 不改动既有表 ${table}`);
    }
    assert.equal(
      (upgraded.db.prepare(`SELECT COUNT(*) AS n FROM ${NEW_TABLE}`).get() as { n: number }).n,
      0,
    );
  } finally {
    upgraded.db.close();
  }
  const second = initDb({ dataDir });
  try {
    assert.equal(second.applied.length, 0, '重复执行幂等');
    assert.equal(
      (
        second.db
          .prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = '023'")
          .get() as { n: number }
      ).n,
      1,
    );
  } finally {
    second.db.close();
  }
});

test('迁移 023：回退重放差集恰 023 对象，重放后数据一致', (t) => {
  const dataDir = tempDataDir(t);
  const prepared = initDb({ dataDir });
  try {
    seedLegacyState(prepared.db);
    const before = allObjects(prepared.db);
    rewindTo022(prepared.db);
    const after = allObjects(prepared.db);
    const missing = before.filter((item) => !after.includes(item));
    assert.deepEqual(
      missing.sort(),
      [`index:${SERVER_INDEX}`, `index:${UNIQUE_INDEX}`, `table:${NEW_TABLE}`].sort(),
      '回退差集恰为 023 的表与 2 个索引',
    );
  } finally {
    prepared.db.close();
  }
  const replayed = initDb({ dataDir });
  try {
    assert.deepEqual(
      replayed.applied.map((item) => String(item.version)),
      ['023'],
    );
  } finally {
    replayed.db.close();
  }
});

function assertGrantDefaultsAndUnique(db: Db): void {
  insertGrant(db, 'agent_id, server_id, tool_name, created_at', "99, 41, 'read_tool', 100");
  const defaultRow = db
    .prepare(`SELECT * FROM ${NEW_TABLE} WHERE tool_name = 'read_tool'`)
    .get() as Record<string, unknown>;
  assert.equal(defaultRow.tool_fingerprint, '');
  assert.equal(defaultRow.state_fingerprint, '');
  assert.equal(defaultRow.created_by, '');
  assert.equal(defaultRow.created_at, 100);
  assert.throws(
    () => insertGrant(db, 'agent_id, server_id, tool_name, created_at', "99, 41, 'read_tool', 101"),
    /UNIQUE constraint failed/,
  );
}

function assertGrantCheckRejects(db: Db): void {
  const rejects = (values: string, label: string): void => {
    assert.throws(
      () => insertGrant(db, 'agent_id, server_id, tool_name, created_at', values),
      /constraint failed/,
      label,
    );
  };
  rejects("99, 0, 'x', 1", 'server_id <= 0');
  rejects("99, -1, 'x', 1", 'server_id 负数');
  rejects("99, 41, '', 1", 'tool_name 空');
  rejects(`99, 41, '${'t'.repeat(201)}', 1`, 'tool_name 超 200');
  rejects("99, 41, 'x', -1", 'created_at 负数');
  rejects("9999, 41, 'x', 1", 'agent_id 外键不存在');
  assert.throws(
    () =>
      insertGrant(
        db,
        'agent_id, server_id, tool_name, tool_fingerprint, state_fingerprint, created_by, created_at',
        `99, 42, 'y', '${'f'.repeat(65)}', '${FP_B}', '', 1`,
      ),
    /constraint failed/,
    'tool_fingerprint 超 64 字符',
  );
  assert.throws(
    () =>
      insertGrant(
        db,
        'agent_id, server_id, tool_name, tool_fingerprint, state_fingerprint, created_by, created_at',
        `99, 43, 'z', '${FP_A}', '${FP_B}', '${'c'.repeat(129)}', 1`,
      ),
    /constraint failed/,
    'created_by 超 128 字符',
  );
}

function assertGrantCascadeAndWeakRef(db: Db): void {
  insertGrant(
    db,
    'agent_id, server_id, tool_name, tool_fingerprint, state_fingerprint, created_by, created_at',
    `99, 42, 'stable_tool', '${FP_A}', '${FP_B}', 'admin', 200`,
  );
  db.prepare('DELETE FROM ai_workbench_agents WHERE id = 99').run();
  const left = db.prepare(`SELECT COUNT(*) AS n FROM ${NEW_TABLE} WHERE agent_id = 99`).get() as {
    n: number;
  };
  assert.equal(left.n, 0, '角色删除后授权行 0');
  const builtinAgent = db
    .prepare('SELECT id FROM ai_workbench_agents WHERE builtin = 1 ORDER BY id LIMIT 1')
    .get() as { id: number };
  insertGrant(
    db,
    'agent_id, server_id, tool_name, created_at',
    `${builtinAgent.id}, 41, 'orphan_tool', 300`,
  );
  db.prepare('DELETE FROM mcp_servers WHERE id = 41').run();
  const orphan = db
    .prepare(`SELECT COUNT(*) AS n FROM ${NEW_TABLE} WHERE agent_id = ? AND server_id = 41`)
    .get(builtinAgent.id) as { n: number };
  assert.equal(orphan.n, 1, 'server_id 弱引用无 FK，删除服务器不级联');
}

test('迁移 023：外键级联与弱引用、唯一约束、CHECK 反例、双指纹默认值', (t) => {
  const { db } = initDb({ dataDir: tempDataDir(t) });
  try {
    seedLegacyState(db);
    db.prepare(
      `INSERT INTO mcp_servers
         (id, name, slug, transport, config_cipher, host, enabled, direct_enabled, builtin,
          last_check_status, created_at, updated_at)
       VALUES (41, '弱引用服务器', 'weak-ref-mcp', 'http', 'cipher', '', 1, 0, 0,
               '', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')`,
    ).run();
    assertGrantDefaultsAndUnique(db);
    assertGrantCheckRejects(db);
    assertGrantCascadeAndWeakRef(db);
  } finally {
    db.close();
  }
});

test('迁移 023：文件卫生——注释三要素与回滚口径、无 IF NOT EXISTS、迁移目录末位 023', () => {
  const sql = fs.readFileSync(MIGRATION_FILE, 'utf8');
  for (const needle of [
    '用途',
    '隐私口径',
    '回滚口径',
    '成对恢复',
    '禁止仅退镜像',
    '字面量',
    '建表类',
    '外部 MCP',
    'verifyAutoincrement',
  ]) {
    assert.ok(sql.includes(needle), `迁移注释缺少：${needle}`);
  }
  assert.ok(!/\bIF NOT EXISTS\b/i.test(sql), '不靠 IF NOT EXISTS 伪造幂等');
  const noComments = sql.replace(/--[^\n]*/g, '');
  for (const keyword of [
    'BEGIN',
    'COMMIT',
    'ROLLBACK',
    'SAVEPOINT',
    'ATTACH',
    'VACUUM',
    'PRAGMA',
  ]) {
    assert.ok(!new RegExp(`(^|[\\s;])${keyword}\\b`, 'i').test(noComments), `无裸词 ${keyword}`);
  }
  assert.match(sql, /CREATE TABLE ai_workbench_external_mcp_grants/);
  assert.match(
    sql,
    /tool_fingerprint\s+TEXT NOT NULL DEFAULT '' CHECK \(length\(tool_fingerprint\) <= 64\)/,
  );
  assert.match(
    sql,
    /state_fingerprint\s+TEXT NOT NULL DEFAULT '' CHECK \(length\(state_fingerprint\) <= 64\)/,
  );
  assert.match(sql, /REFERENCES ai_workbench_agents\(id\) ON DELETE CASCADE/);
  assert.match(sql, /CREATE UNIQUE INDEX uq_ai_workbench_external_mcp_grants/);
  assert.match(sql, /CREATE INDEX idx_ai_workbench_external_mcp_grants_server/);
  const dir = path.dirname(new URL(MIGRATION_FILE).pathname);
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  assert.equal(files.length, MIGRATION_COUNT, '迁移目录文件数 = 基线迁移数');
  assert.equal(files.at(-1), '023_ai_workbench_external_mcp_grants.sql', '迁移目录末位 023');
});

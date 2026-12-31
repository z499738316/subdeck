/*
 * 迁移 022 演练（Phase 3 批次 1，AC-01 / prep §1）：产出表 ai_workbench_outputs。
 * 空库全链、001–021 存量库增量（数据/覆盖列逐行保真）、幂等、回退重放（表 / 索引名
 * 字面量逆序、差集断言）、列级 CHECK 反例、文件卫生、CLI 演练（dist/scripts/db-migrate.js）。
 * 一律临时 DATA_DIR（700），不碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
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

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NEW_TABLE = 'ai_workbench_outputs';
const NEW_INDEX = 'idx_ai_workbench_outputs_type';
const MIGRATION_FILE = new URL(
  '../src/platform/migrations/sql/022_ai_workbench_outputs.sql',
  import.meta.url,
);
const OUTPUT_COLUMNS = [
  'id',
  'type',
  'title',
  'definition',
  'schedule',
  'delivery',
  'enabled',
  'last_generated_at',
  'content',
  'created_by',
  'created_at',
  'updated_at',
];

function tempDataDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mig022-'));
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

function outputColumns(db: Db): string[] {
  return (db.prepare(`PRAGMA table_info(${NEW_TABLE})`).all() as Array<{ name: string }>).map(
    (column) => column.name,
  );
}

function tableNames(db: Db): string[] {
  return (
    db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

function indexColumns(db: Db): string[] {
  return (db.prepare(`PRAGMA index_info(${NEW_INDEX})`).all() as Array<{ name: string }>).map(
    (column) => column.name,
  );
}

function snapshotBusinessTables(db: Db): Record<string, unknown[]> {
  const snapshot: Record<string, unknown[]> = {};
  for (const name of [...FULL_CHAIN_TABLES].sort()) {
    if (name === NEW_TABLE || name === 'schema_migrations') continue;
    snapshot[name] = db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all() as unknown[];
  }
  return snapshot;
}

function assertBusinessUnchanged(db: Db, snapshot: Record<string, unknown[]>): void {
  for (const [table, rows] of Object.entries(snapshot)) {
    const after = db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all() as unknown[];
    assert.deepEqual(after, rows, `迁移 022 不改动既有表 ${table}（逐行逐列保真）`);
  }
}

test('迁移 022：空库全链首启——产出表与索引存在、全链表 72、0 行、外键检查空', (t) => {
  const first = initDb({ dataDir: tempDataDir(t) });
  try {
    assert.equal(first.applied.at(-1)?.version, MIGRATION_LATEST);
    assert.equal(MIGRATION_LATEST, '023', '当前最新迁移为 023（批 7）');
    assert.equal(first.applied.length, MIGRATION_COUNT);
    assert.equal(
      first.applied.filter((item) => String(item.version) === '022').length,
      1,
      '022 应用一次',
    );
    const tables = tableNames(first.db);
    assert.ok(tables.includes(NEW_TABLE), '产出表存在');
    assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT, '全链表数（基线读取）');
    assert.equal(FULL_CHAIN_TABLE_COUNT, 72, '当前全链路 72 表（021 的 71 + 022 + 023）');
    assert.equal(tablesAt('022') - tablesAt('021'), 1, '021 → 022 差集恰 1 表');
    assert.ok(FULL_CHAIN_TABLES.includes(NEW_TABLE));
    assert.equal(
      (first.db.prepare(`SELECT COUNT(*) AS n FROM ${NEW_TABLE}`).get() as { n: number }).n,
      0,
      '产出表迁移后 0 行',
    );
    assert.deepEqual(
      outputColumns(first.db).slice().sort(),
      [...OUTPUT_COLUMNS].sort(),
      '产出表 12 列（不加版本号列、不设 name 列）',
    );
    assert.ok(
      first.db
        .prepare("SELECT name FROM sqlite_master WHERE type='index' AND name=?")
        .get(NEW_INDEX),
      '索引 idx_ai_workbench_outputs_type 存在',
    );
    assert.deepEqual(indexColumns(first.db), ['type', 'enabled'], '索引列顺序 (type, enabled)');
    assert.equal(
      first.db.prepare(`PRAGMA foreign_key_list(${NEW_TABLE})`).all().length,
      0,
      '产出表无外键',
    );
    assert.equal(first.db.prepare('PRAGMA foreign_key_check').all().length, 0, '外键检查空');
  } finally {
    first.db.close();
  }
});

function seedLegacyState(db: Db): void {
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
        enabled, description_override, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES ('probe_output_tool', 'op_probe_output', 'POST', 'tool:probe/create',
             '存量能力覆盖行描述（不少于二十个字符以上的长度要求）', '{}', 'write', 0,
             1, '管理员覆盖描述', '["安全审计员"]', 'tool', 'h-hash', 0, 10, 10)`,
  ).run();
  db.prepare(
    `INSERT INTO ai_workbench_triggers
       (name, type, schedule, prompt_template, enabled, preset_key, created_by, created_at, updated_at)
     VALUES ('存量启用触发器', 'cron', '0 8 * * *', '模板甲', 1, NULL, 'proposal', 1, 1)`,
  ).run();
  db.prepare(
    `INSERT INTO ai_workbench_triggers
       (name, type, schedule, prompt_template, enabled, preset_key, created_by, created_at, updated_at)
     VALUES ('存量值班总结', 'cron', '0 9 * * *', '模板乙', 0, 'daily', 'proposal', 2, 2)`,
  ).run();
  db.prepare(
    `INSERT INTO ai_workbench_conversations (id, title, created_at, updated_at, last_message_at)
     VALUES (1, '存量会话', 0, 0, 0)`,
  ).run();
  db.prepare(
    `INSERT INTO ai_workbench_runs
       (conversation_id, source, agent_reason, input, title, model, trigger_id, trigger_type, created_at)
     VALUES (1, 'conversation', 'auto', '存量输入', '存量运行', 'unit-model', 1, 'cron', 42)`,
  ).run();
  db.prepare(
    "INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail, username) VALUES ('2026-12-01T00:00:00.000Z', 'ai.trigger.created', 'ai_workbench_trigger', 1, '存量', '{}', 'admin')",
  ).run();
}

/** 模拟 021 形态：按表 / 索引名字面量撤 022（先删索引再删表，删迁移记录）。 */
function rewindTo021(db: Db): void {
  db.exec(`DROP INDEX ${NEW_INDEX}`);
  db.exec(`DROP TABLE ${NEW_TABLE}`);
  db.prepare("DELETE FROM schema_migrations WHERE version = '022'").run();
}

function assertCapabilityAndRoles(db: Db): void {
  const capability = db
    .prepare(
      "SELECT enabled, description_override, role_visibility FROM ai_workbench_capabilities WHERE tool_name = 'probe_output_tool'",
    )
    .get() as { enabled: number; description_override: string; role_visibility: string };
  assert.deepEqual(
    {
      enabled: capability.enabled,
      description_override: capability.description_override,
      role_visibility: capability.role_visibility,
    },
    { enabled: 1, description_override: '管理员覆盖描述', role_visibility: '["安全审计员"]' },
  );
  const roles = db
    .prepare('SELECT name FROM ai_workbench_agents WHERE builtin = 1 ORDER BY id')
    .all() as Array<{ name: string }>;
  assert.equal(roles.length, 6, '内置角色预置数据不变');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
}

function seedAndRewind(t: { after(fn: () => unknown): unknown }): {
  dataDir: string;
  snapshot: Record<string, unknown[]>;
} {
  const dataDir = tempDataDir(t);
  const seeded = initDb({ dataDir });
  try {
    seedLegacyState(seeded.db);
    const snapshot = snapshotBusinessTables(seeded.db);
    rewindTo021(seeded.db);
    assert.equal(tableNames(seeded.db).includes(NEW_TABLE), false, '已撤到 021 形态');
    return { dataDir, snapshot };
  } finally {
    seeded.db.close();
  }
}

function assertUpgradedFrom021(db: Db, snapshot: Record<string, unknown[]>): string[] {
  assert.deepEqual(
    (
      db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get('022') as
        { version: string } | undefined
    )?.version,
    '022',
  );
  assertBusinessUnchanged(db, snapshot);
  assert.equal(
    (db.prepare(`SELECT COUNT(*) AS n FROM ${NEW_TABLE}`).get() as { n: number }).n,
    0,
    '增量升级后产出表 0 行',
  );
  assertCapabilityAndRoles(db);
  return allObjects(db);
}

test('迁移 022：001–021 存量库增量——既有表逐行保真、能力覆盖与角色数据不变、幂等', (t) => {
  const { dataDir, snapshot } = seedAndRewind(t);
  const upgraded = initDb({ dataDir });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => String(item.version)),
      ['022'],
      '只重放被撤回的 022（023 仍已应用）',
    );
    assert.equal(upgraded.skipped.length, MIGRATION_COUNT - 1);
    assertUpgradedFrom021(upgraded.db, snapshot);
  } finally {
    upgraded.db.close();
  }
  const second = initDb({ dataDir });
  try {
    assert.equal(second.applied.length, 0);
    assert.equal(second.skipped.length, MIGRATION_COUNT);
    assert.equal(
      (
        second.db
          .prepare("SELECT COUNT(*) AS n FROM schema_migrations WHERE version = '022'")
          .get() as { n: number }
      ).n,
      1,
      '迁移记录不重复',
    );
  } finally {
    second.db.close();
  }
});

test('迁移 022：回退重放（字面量逆序）差集恰 022 对象，重放后数据校验一致', (t) => {
  const { dataDir, snapshot } = seedAndRewind(t);
  const prepared = initDb({ dataDir });
  let beforeRollback: string[];
  try {
    beforeRollback = assertUpgradedFrom021(prepared.db, snapshot);
    rewindTo021(prepared.db);
    const after = allObjects(prepared.db);
    const missing = beforeRollback.filter((item) => !after.includes(item));
    assert.deepEqual(
      missing.slice().sort(),
      [`index:${NEW_INDEX}`, `table:${NEW_TABLE}`].sort(),
      '回退差集恰为 022 的表与索引（其余对象零变化）',
    );
    assert.ok(!/ai_%/.test(JSON.stringify(missing)), '无前缀通配差集');
  } finally {
    prepared.db.close();
  }
  const replayed = initDb({ dataDir });
  try {
    assert.deepEqual(
      replayed.applied.map((item) => String(item.version)),
      ['022'],
      '回退后重放 022 成功',
    );
    assertBusinessUnchanged(replayed.db, snapshot);
    assert.equal(
      (replayed.db.prepare(`SELECT COUNT(*) AS n FROM ${NEW_TABLE}`).get() as { n: number }).n,
      0,
      '重放后产出表 0 行',
    );
  } finally {
    replayed.db.close();
  }
});

function assertMigrationDirectoryFiles(migrationFile: URL): void {
  const dir = path.dirname(fileURLToPath(migrationFile));
  const files = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.sql'))
    .sort();
  assert.equal(files.length, MIGRATION_COUNT, '迁移目录文件数 = 基线迁移数');
  assert.equal(
    files.at(-1),
    '023_ai_workbench_external_mcp_grants.sql',
    '迁移目录末位 023（批 7）',
  );
  for (const name of [
    '016_ai_workbench_capabilities.sql',
    '017_ai_workbench_runtime.sql',
    '018_ai_workbench_proposals_knowledge.sql',
    '019_ai_workbench_triggers.sql',
    '020_ai_trigger_delivery_records.sql',
    '021_ai_trigger_digest_preset.sql',
    '022_ai_workbench_outputs.sql',
  ]) {
    assert.ok(fs.statSync(path.join(dir, name)).isFile(), `${name} 存在且未被改动`);
  }
}

test('迁移 022：文件卫生——注释三要素与回滚口径、无 IF NOT EXISTS / 额外语句、迁移目录末位 022', () => {
  const sql = fs.readFileSync(MIGRATION_FILE, 'utf8');
  for (const needle of [
    '用途',
    '隐私口径',
    '回滚口径',
    '禁止只退镜像',
    '成对恢复',
    '字面量',
    '建表类',
    'AI 工作台产出',
  ]) {
    assert.ok(sql.includes(needle), `迁移注释缺少：${needle}`);
  }
  assert.ok(!/\bIF NOT EXISTS\b/i.test(sql), '不靠 IF NOT EXISTS 伪造幂等');
  const noComments = sql.replace(/--[^\n]*/g, '');
  assert.ok(!/CASE[\s\S]*END/i.test(noComments), '无 CASE…END');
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
    assert.ok(!bare.test(noComments), `无裸词 ${keyword}`);
  }
  assert.ok(!/ai_%/i.test(sql), '无按前缀通配');
  assert.match(sql, /CREATE TABLE ai_workbench_outputs/);
  assert.match(sql, /title\s+TEXT NOT NULL UNIQUE/);
  assert.match(sql, /CHECK \(\s*type IN \('widget', 'report', 'postmortem'\)\)/);
  assert.match(
    sql,
    /CREATE INDEX idx_ai_workbench_outputs_type\s+ON ai_workbench_outputs\(type, enabled\)/,
  );
  assertMigrationDirectoryFiles(MIGRATION_FILE);
});

test('迁移 022：列级 CHECK 反例（type/title/enabled/长度/时间戳）、默认值与 12 列完整性', (t) => {
  const { db } = initDb({ dataDir: tempDataDir(t) });
  try {
    const insert = (columns: string, values: string): void => {
      db.exec(`INSERT INTO ${NEW_TABLE} (${columns}) VALUES (${values})`);
    };
    // 正例：仅 title（其余走 DEFAULT）；definition/delivery 默认 '{}'、enabled 默认 1。
    insert('title', "'默认行'");
    const defaultRow = db
      .prepare(`SELECT * FROM ${NEW_TABLE} WHERE title = '默认行'`)
      .get() as Record<string, unknown>;
    assert.equal(defaultRow.type, 'widget', 'type 默认值');
    assert.equal(defaultRow.definition, '{}', 'definition 默认值');
    assert.equal(defaultRow.delivery, '{}', 'delivery 默认值');
    assert.equal(defaultRow.enabled, 1, 'enabled 默认 1');
    assert.equal(defaultRow.content, null);
    assert.equal(defaultRow.last_generated_at, null);
    assert.equal(defaultRow.created_by, null);
    assert.equal(defaultRow.created_at, 0);
    assert.equal(defaultRow.updated_at, 0);
    // 正例：完整行（report + schedule + content）。
    insert(
      'type, title, definition, schedule, delivery, enabled, last_generated_at, content, created_by, created_at, updated_at',
      "'report', '完整行', '{\"reportKind\":\"traffic\",\"period\":\"day\"}', '0 9 * * 1', '{\"channelIds\":[1]}', 0, 100, '正文', 'proposal', 1, 2",
    );
    const rejects = (
      columns: string,
      values: string,
      label: string,
      pattern = /constraint failed/,
    ): void => {
      assert.throws(() => insert(columns, values), pattern, label);
    };
    rejects('type, title', "'chart', '非法类型'", 'type 枚举外');
    rejects('type, title', "'WEBHOOK', '非法类型二'", 'type 大小写/枚举外');
    rejects('title', "''", '空标题');
    rejects('title', `'${'名'.repeat(65)}'`, '标题超 64 字符');
    rejects('title', "'默认行'", 'title UNIQUE 冲突', /UNIQUE constraint failed/);
    rejects('title, type', "'默认行', 'report'", '跨类型 title 唯一', /UNIQUE constraint failed/);
    rejects('title, enabled', "'enabled2', 2", 'enabled 非 0/1');
    rejects('title, enabled', "'enabled-1', -1", 'enabled 负数');
    rejects(
      'title, definition',
      `'定义超长', '${'x'.repeat(131073)}'`,
      'definition 超 131072 字符',
    );
    rejects('title, definition', "'定义过短', 'x'", 'definition 少于 2 字符');
    rejects('title, delivery', `'投递超长', '${'x'.repeat(8193)}'`, 'delivery 超 8192 字符');
    rejects('title, schedule', `'计划超长', '${'x'.repeat(513)}'`, 'schedule 超 512 字符');
    rejects('title, schedule', "'计划空串', ''", 'schedule 空串');
    rejects('title, content', `'正文超长', '${'x'.repeat(131073)}'`, 'content 超 131072 字符');
    rejects('title, last_generated_at', "'时间负', -1", 'last_generated_at 负数');
    rejects('title, created_at', "'创建负', -1", 'created_at 负数');
    rejects('title, updated_at', "'更新负', -1", 'updated_at 负数');
  } finally {
    db.close();
  }
});

test('迁移 022：CLI 演练（dist/scripts/db-migrate.js apply）空库全链与幂等', (t) => {
  const dir = tempDataDir(t);
  const run = () =>
    spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'dist', 'scripts', 'db-migrate.js'), 'apply', '--data-dir', dir],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    );
  const first = run();
  assert.equal(first.status, 0, first.stderr || first.stdout);
  const second = run();
  assert.equal(second.status, 0, second.stderr || second.stdout);
  const db = new Database(path.join(dir, 'subdeck.db'));
  try {
    const row = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get() as {
      v: string;
    };
    assert.equal(row.v, '023');
    const count = db
      .prepare(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
      )
      .get() as { n: number };
    assert.equal(count.n, FULL_CHAIN_TABLE_COUNT);
    assert.ok(
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='ai_workbench_outputs'",
        )
        .get(),
    );
  } finally {
    db.close();
  }
});

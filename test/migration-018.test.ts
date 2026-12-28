/*
 * 迁移 018 演练（Phase 1 批次 3，AC-03）：两张新表（提案 / 知识块）、空库全链、存量增量、
 * 幂等、回滚差集（按表 / 索引名字面量）、CHECK 反例与迁移器探针兼容。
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

const NEW_TABLES = ['ai_workbench_proposals', 'ai_workbench_knowledge_chunks'];

function tempDataDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mig018-'));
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

function assertRollbackDiff(beforeObjects: string[], dataDir: string, tables: string[]): void {
  const manual = initDb({ dataDir });
  try {
    for (const name of tables) manual.db.exec(`DROP TABLE ${name}`);
    manual.db.prepare("DELETE FROM schema_migrations WHERE version = '018'").run();
    const after = allObjects(manual.db);
    const missing = beforeObjects.filter((item) => !after.includes(item));
    assert.ok(
      missing.every(
        (item) =>
          item.includes('ai_workbench_proposals') || item.includes('ai_workbench_knowledge'),
      ),
      `差集只含 018 对象（实际：${JSON.stringify(missing)}）`,
    );
    assert.ok(missing.includes('table:ai_workbench_proposals'));
    assert.ok(missing.includes('table:ai_workbench_knowledge_chunks'));
    assert.ok(missing.includes('index:idx_ai_workbench_proposals_status'));
    assert.ok(missing.includes('index:idx_ai_workbench_knowledge_version'));
  } finally {
    manual.db.close();
  }
}

test('迁移 018：空库全链 18 项、2 新表 0 行、表数 68、差集恰 2 表与索引', (t) => {
  const dataDir = tempDataDir(t);
  const first = initDb({ dataDir });
  try {
    const applied018 = first.applied.find((item) => item.version === '018');
    assert.deepEqual(applied018, { version: '018', name: 'ai_workbench_proposals_knowledge' });
    assert.equal(first.applied.length, MIGRATION_COUNT);
    assert.equal(MIGRATION_LATEST > '018', true, '018 之后存在后续迁移（019 起）');
    const tables = (
      first.db
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    for (const name of NEW_TABLES) assert.ok(tables.includes(name), `${name} 存在`);
    assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT, '全链表数（从基线读取）');
    assert.equal(tablesAt('018') - tablesAt('017'), 2, '017 → 018 差集恰 2 表');
    for (const name of NEW_TABLES) {
      const n = (first.db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get() as { n: number }).n;
      assert.equal(n, 0, `${name} 0 行`);
    }
    assert.ok(FULL_CHAIN_TABLES.includes('ai_workbench_proposals'));
    assert.equal(first.db.prepare('PRAGMA foreign_key_check').all().length, 0, '外键检查空');
  } finally {
    first.db.close();
  }
});

test('迁移 018：存量库（017 形态）只应用 018，既有数据零变化；幂等；回滚差集', (t) => {
  const dataDir = tempDataDir(t);
  const seeded = initDb({ dataDir });
  let beforeObjects: string[];
  try {
    beforeObjects = allObjects(seeded.db);
    for (const name of NEW_TABLES) seeded.db.exec(`DROP TABLE ${name}`);
    seeded.db.prepare("DELETE FROM schema_migrations WHERE version = '018'").run();
    seeded.db
      .prepare(
        `INSERT INTO ai_workbench_conversations (id, title, created_at, updated_at, last_message_at)
         VALUES (1, '既有会话', 0, 0, 0)`,
      )
      .run();
  } finally {
    seeded.db.close();
  }
  const upgraded = initDb({ dataDir });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => String(item.version)),
      ['018'],
    );
    assert.equal(upgraded.skipped.length, MIGRATION_COUNT - 1);
    assert.equal(
      (
        upgraded.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_conversations').get() as {
          n: number;
        }
      ).n,
      1,
      '既有数据零变化',
    );
  } finally {
    upgraded.db.close();
  }
  const second = initDb({ dataDir });
  try {
    assert.equal(second.applied.length, 0);
    assert.equal(second.skipped.length, MIGRATION_COUNT);
  } finally {
    second.db.close();
  }
  assertRollbackDiff(beforeObjects, dataDir, NEW_TABLES);
  const rebuilt = initDb({ dataDir });
  try {
    assert.deepEqual(
      rebuilt.applied.map((item) => String(item.version)),
      ['018'],
    );
    assert.deepEqual(allObjects(rebuilt.db), beforeObjects, '重放后 sqlite_master 逐行还原');
  } finally {
    rebuilt.db.close();
  }
});

function assertProposalCheckRejects(db: Db): void {
  const insert = (columns: string, values: string): void =>
    db.exec(`INSERT INTO ai_workbench_proposals (${columns}) VALUES (${values})`);
  const cols =
    'number_text, tool_name, operation_id, method, path, kind, title, payload, status, created_at';
  insert(
    cols,
    "'PB-000001', 'toggle_monitor', 'monitorsEnabled', 'PUT', '/api/v1/monitors/:id/enabled', 'toggle', 't', '{}', 'pending', 0",
  );
  assert.throws(
    () =>
      insert(
        cols,
        "'PB-000002', 'x', 'op', 'PUT', '/api/v1/x', 'bogus_kind', 't', '{}', 'pending', 0",
      ),
    'kind 枚举',
  );
  assert.throws(
    () =>
      insert(
        cols,
        "'PB-000003', 'x', 'op', 'PUT', '/api/v1/x', 'toggle', 't', '{}', 'executing', 0",
      ),
    'status 枚举',
  );
  assert.throws(
    () =>
      insert(cols, "'PB-000004', 'x', 'op', 'GET', '/api/v1/x', 'create', 't', '{}', 'pending', 0"),
    'method 枚举',
  );
  assert.throws(
    () =>
      insert(
        'number_text, tool_name, operation_id, method, path, kind, risk, elevated, title, payload, created_at',
        "'PB-000005', 'x', 'op', 'DELETE', '/api/v1/x', 'delete', 'delete', 1, 't', '{}', 0",
      ),
    'elevated 仅 write 可为 1',
  );
  assert.throws(
    () =>
      insert(
        'number_text, tool_name, operation_id, method, path, kind, risk, title, payload, created_at',
        "'PB-000006', 'x', 'op', 'DELETE', '/api/v1/x', 'update', 'delete', 't', '{}', 0",
      ),
    'risk=delete 必须 kind ∈ (delete,batch)',
  );
  assert.throws(
    () =>
      insert(cols, "'PB-000001', 'x', 'op', 'PUT', '/api/v1/x', 'toggle', 't', '{}', 'pending', 0"),
    '编号唯一',
  );
}

function assertKnowledgeChunkRejects(db: Db): void {
  const hash = 'a'.repeat(64);
  const chunk =
    "INSERT INTO ai_workbench_knowledge_chunks (doc_path, doc_version, chunk_index, title, content, content_hash, built_at) VALUES ('docs/README.md', '4.34.0', 0, 't', '内容', '" +
    hash +
    "', 0)";
  db.exec(chunk);
  assert.throws(() => db.exec(chunk), '三列唯一');
  // 探针行兼容（verifyAutoincrement 只插无默认值 NOT NULL 列）
  db.exec(
    "INSERT INTO ai_workbench_proposals (number_text, tool_name, operation_id, path, title, payload, created_at) VALUES ('__b2_probe_aaaaaaaaaaaa__', '__b2_probe_aaaaaaaaaaaa__', '__b2_probe_aaaaaaaaaaaa__', '/api/v1/x', '__b2_probe_aaaaaaaaaaaa__', '__b2_probe_aaaaaaaaaaaa__', 0)",
  );
}

test('迁移 018：CHECK 反例（kind/status/risk/elevated 组合/知识块唯一/探针兼容）', (t) => {
  const dataDir = tempDataDir(t);
  const { db } = initDb({ dataDir });
  try {
    assertProposalCheckRejects(db);
    assertKnowledgeChunkRejects(db);
  } finally {
    db.close();
  }
});

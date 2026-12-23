/*
 * 4.10.0 迁移 006：追加式表/列、幂等、外键与完整性。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { Database } from 'node:sqlite';
import { initDb } from '../src/platform/db.js';
import { readMigrations } from '../src/platform/migrations/runner.js';

const SQL_DIR = path.join(process.cwd(), 'dist', 'src', 'platform', 'migrations', 'sql');

function tempDir(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-006-'));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: Database, sql: string) {
  const row = db.prepare(sql).get();
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

function tableNames(db: Database) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => row.name);
}

function columns(db: Database, table: string) {
  return db.prepare(`PRAGMA table_info(${table})`).all();
}

test('006 迁移文件：版本/名称与只加不删内容', () => {
  const migrations = readMigrations(SQL_DIR);
  assert.equal(migrations.length, 14);
  const last = migrations[5];
  assert.equal(last.version, '006');
  assert.equal(last.name, 'monitoring_assertions_events');
  assert.equal(last.file, '006_monitoring_assertions_events.sql');
  assert.match(last.sql, /ALTER TABLE service_monitors ADD COLUMN assertions_json/);
  assert.match(last.sql, /ALTER TABLE service_monitors ADD COLUMN last_failure_reason/);
  assert.match(last.sql, /CREATE TABLE IF NOT EXISTS monitor_maintenance_windows/);
  assert.match(last.sql, /CREATE TABLE IF NOT EXISTS monitor_maintenance_notify_state/);
  assert.match(last.sql, /CREATE TABLE IF NOT EXISTS status_page_events/);
  assert.match(last.sql, /CREATE TABLE IF NOT EXISTS status_page_event_updates/);
  assert.match(last.sql, /CREATE TABLE IF NOT EXISTS resource_change_notify_state/);
  assert.equal(/DROP\s+TABLE|DELETE\s+FROM|PRAGMA|ATTACH/i.test(last.sql), false);
});

test('空库应用迁移：新增表/列/索引，旧列默认空', (t) => {
  const dir = tempDir(t);
  const { db } = initDb({ dataDir: dir });
  t.after(() => db.close());
  const applied = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all();
  assert.deepEqual(
    applied.map((row) => row.version),
    [
      '001',
      '002',
      '003',
      '004',
      '005',
      '006',
      '007',
      '008',
      '009',
      '010',
      '011',
      '012',
      '013',
      '014',
    ],
  );
  const tables = tableNames(db);
  for (const table of [
    'monitor_maintenance_windows',
    'monitor_maintenance_notify_state',
    'status_page_events',
    'status_page_event_updates',
    'resource_change_notify_state',
  ]) {
    assert.ok(tables.includes(table), table);
  }
  const columnsOf = columns(db, 'service_monitors');
  const names = columnsOf.map((column) => column.name);
  assert.ok(names.includes('assertions_json'));
  assert.ok(names.includes('last_failure_reason'));
  const assertions = columnsOf.find((column) => column.name === 'assertions_json');
  assert.ok(assertions, '缺少 assertions_json 列');
  assert.equal(assertions.dflt_value, "'{}'");
  const reason = columnsOf.find((column) => column.name === 'last_failure_reason');
  assert.ok(reason, '缺少 last_failure_reason 列');
  assert.equal(reason.dflt_value, "''");
  assert.equal(requireRow(db, 'PRAGMA integrity_check').integrity_check, 'ok');
  const fk = db.prepare('PRAGMA foreign_key_check').all();
  assert.deepEqual(fk, []);
});

test('幂等：二次初始化应用 0 个迁移，表数不变', (t) => {
  const dir = tempDir(t);
  const first = initDb({ dataDir: dir });
  const before = tableNames(first.db).length;
  first.db.close();
  const second = initDb({ dataDir: dir });
  t.after(() => second.db.close());
  assert.equal(tableNames(second.db).length, before);
  assert.equal(Number(requireRow(second.db, 'SELECT COUNT(*) AS n FROM schema_migrations').n), 14);
});

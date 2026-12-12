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
  assert.equal(migrations.length, 7);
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
    ['001', '002', '003', '004', '005', '006', '007'],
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
  assert.equal(assertions.dflt_value, "'{}'");
  const reason = columnsOf.find((column) => column.name === 'last_failure_reason');
  assert.equal(reason.dflt_value, "''");
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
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
  assert.equal(Number(second.db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get().n), 7);
});

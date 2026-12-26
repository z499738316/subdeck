/*
 * 迁移 010/011/012 链（D-AC-12 + 4.26.0）：
 * - 010 建表 schema（临时旧链库上断言，010 字节不变）；
 * - 全链 001–016：012 drop L1 两表、013 加显示名列、014 展开聚合目标对外名（不改表）、015 新增测速结果表，净结果 60 表、L2 三表保留、幂等；
 * - schema 文档同步；旧迁移集 fail-fast 与 checksum 漂移阻断。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { createBackup } from '../src/platform/backup.js';
import { restoreBackup } from '../src/platform/restore.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { readMigrations, applyMigrations } from '../src/platform/migrations/runner.js';
import { PlatformError } from '../src/platform/errors.js';
import { buildApp } from '../src/composition/fastify-app.js';
import {
  MIGRATION_COUNT,
  MIGRATION_LATEST,
  MIGRATION_VERSIONS,
  FULL_CHAIN_TABLE_COUNT,
  tablesAt,
} from './helpers/structure-baseline.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const SQL_DIR = path.join(ROOT, 'dist', 'src', 'platform', 'migrations', 'sql');

function tempDir(label: string) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `subdeck-plugins-${label}-`));
}

function sha256File(file: string) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function oldMigrationsDir(versions: string[]) {
  const dir = tempDir('oldmigrations');
  for (const version of versions) {
    const name = fs
      .readdirSync(SQL_DIR)
      .find((entry) => entry.startsWith(`${version}_`) && entry.endsWith('.sql'));
    assert.ok(name, version);
    fs.copyFileSync(path.join(SQL_DIR, name), path.join(dir, name));
  }
  return dir;
}

type RestoredApp = {
  inject(options: { method: string; url: string; headers?: Record<string, string> }): Promise<{
    statusCode: number;
    payload: string;
    headers: Record<string, string>;
  }>;
  close(): Promise<unknown>;
};

async function buildRestoredApp(
  db: NonNullable<Parameters<typeof buildApp>[0]>['db'],
  dataDir: string,
) {
  return (await buildApp({ db, dataDir })) as unknown as RestoredApp;
}

/** 只应用到 010 的旧链库（001–010），断言 010 建表 schema 与迁移文档一致。 */
function assertPluginSchema(db: NonNullable<ReturnType<typeof initDb>['db']>) {
  const pluginColumns = db
    .prepare('PRAGMA table_info(plugins)')
    .all()
    .map((row) => String(row.name));
  assert.deepEqual(pluginColumns, [
    'id',
    'name',
    'version',
    'api_version',
    'entry',
    'description',
    'hook',
    'source',
    'source_bytes',
    'enabled',
    'auto_disabled',
    'last_error_category',
    'last_error_at',
    'revision',
    'created_at',
    'updated_at',
  ]);
  const bindingColumns = db
    .prepare('PRAGMA table_info(plugin_aggregate_bindings)')
    .all()
    .map((row) => String(row.name));
  assert.deepEqual(bindingColumns, ['aggregate_id', 'plugin_id', 'created_at']);
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  const indexes = db
    .prepare('PRAGMA index_list(plugin_aggregate_bindings)')
    .all()
    .map((row) => String(row.name));
  assert.ok(indexes.includes('idx_plugin_aggregate_bindings_plugin'));
  const fk = db.prepare('PRAGMA foreign_key_list(plugin_aggregate_bindings)').all() as Array<{
    table: string;
    on_delete: string;
  }>;
  assert.deepEqual(fk.map((row) => `${row.table}:${row.on_delete}`).sort(), [
    'aggregates:CASCADE',
    'plugins:CASCADE',
  ]);
}

function tablesOf(db: { prepare(sql: string): { all(): Array<Record<string, unknown>> } }) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));
}

const LEGACY_VERSIONS = ['001', '002', '003', '004', '005', '006', '007', '008', '009'];

/** 在 001–009 旧链库中种入一个聚合与 settings 探针。 */
function seedLegacyData(
  db: NonNullable<ReturnType<typeof initDb>['db']>,
  slug: string,
  settingsKey: string,
) {
  db.prepare(
    `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, rule_policies, options, config, enabled, hidden, revision, created_at, updated_at)
     VALUES (?, '旧聚合', 'rules', '', '[]', '{}', '{}', '{}', 1, 0, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')`,
  ).run(slug);
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(settingsKey, 'keep-me');
}

test('010 schema（旧链库只应用 010）：新表为空、约束/索引/外键与迁移文件一致', (t) => {
  const dataDir = tempDir('m010');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const oldDir = oldMigrationsDir(LEGACY_VERSIONS);
  t.after(() => fs.rmSync(oldDir, { recursive: true, force: true }));
  const before = initDb({ dataDir, migrationsDir: oldDir });
  try {
    assert.equal(tablesOf(before.db).length, tablesAt('009'));
    before.db
      .prepare(
        `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, rule_policies, options, config, enabled, hidden, revision, created_at, updated_at)
         VALUES ('m010-agg', '旧聚合', 'rules', '', '[]', '{}', '{}', '{}', 1, 0, 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z')`,
      )
      .run();
  } finally {
    before.db.close();
  }
  const with010 = oldMigrationsDir([...LEGACY_VERSIONS, '010']);
  t.after(() => fs.rmSync(with010, { recursive: true, force: true }));
  const upgraded = initDb({ dataDir, migrationsDir: with010 });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => item.version),
      ['010'],
    );
    const tables = tablesOf(upgraded.db);
    assert.equal(tables.length, tablesAt('010'));
    assert.equal(tables.includes('plugins'), true);
    assert.equal(tables.includes('plugin_aggregate_bindings'), true);
    for (const table of ['plugins', 'plugin_aggregate_bindings']) {
      const count = upgraded.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
        n: number;
      };
      assert.equal(Number(count.n), 0);
    }
    const probe = upgraded.db
      .prepare("SELECT value FROM settings WHERE key = 'm010_probe'")
      .get() as { value: string } | undefined;
    assert.equal(probe, undefined);
    assertPluginSchema(upgraded.db);
  } finally {
    upgraded.db.close();
  }
});

test('全链 001–016：011–015 顺次应用、012 drop L1 两表、净 60 表且 L2 三表保留、幂等', (t) => {
  const dataDir = tempDir('m012');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const oldDir = oldMigrationsDir(LEGACY_VERSIONS);
  t.after(() => fs.rmSync(oldDir, { recursive: true, force: true }));
  const before = initDb({ dataDir, migrationsDir: oldDir });
  try {
    assert.equal(tablesOf(before.db).length, tablesAt('009'));
    seedLegacyData(before.db, 'm012-014', 'm012_probe');
  } finally {
    before.db.close();
  }
  const upgraded = initDb({ dataDir });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => item.version),
      MIGRATION_VERSIONS.slice(9),
    );
    assert.deepEqual(
      upgraded.skipped.map((item) => item.version),
      LEGACY_VERSIONS,
    );
    assertUpgradedTables(upgraded.db);
    const probe = upgraded.db
      .prepare("SELECT value FROM settings WHERE key = 'm012_probe'")
      .get() as { value: string };
    assert.equal(probe.value, 'keep-me', '012 只 drop 两表，其余数据不动');
    const agg = upgraded.db.prepare("SELECT id FROM aggregates WHERE slug = 'm012-014'").get() as
      { id: number } | undefined;
    assert.ok(agg, '其余表行数与输入基线一致');
  } finally {
    upgraded.db.close();
  }
  const again = initDb({ dataDir });
  try {
    assert.deepEqual(again.applied, []);
    assert.equal(again.skipped.length, MIGRATION_COUNT);
  } finally {
    again.db.close();
  }
});

/** 断言升级后的表集合：60 表、两表不存在、L2 三表保留、迁移末位 015。 */

/** R9/R12：012 只含两条 DROP TABLE IF EXISTS，先子表后父表，无其他语句。 */
function assertSql012Shape(sql: string) {
  const statements = sql
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('--'))
    .join('\n')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);
  assert.deepEqual(statements, [
    'DROP TABLE IF EXISTS plugin_aggregate_bindings',
    'DROP TABLE IF EXISTS plugins',
  ]);
}

/** 种入一个 rules 资源并返回其 id（历史旧库公开输出用）。 */
function seedLegacyRule(db: NonNullable<ReturnType<typeof initDb>['db']>): number {
  return Number(
    db
      .prepare(
        `INSERT INTO resources (slug, name, kind, content, description, enabled, revision, rule_type, behavior, format, interval, source_url, source_auto_update, source_interval, ai_models, ai_endpoints, ai_capabilities, ai_type_config, ai_limits, created_at, updated_at)
         VALUES ('m012r-rule', '规则', 'rules', 'DOMAIN-SUFFIX,old.example.test,PROXY', '', 1, 1, 'proxy', 'classical', 'text', 86400, '', 0, 21600, '[]', '[]', '[]', '{}', '{}', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')`,
      )
      .run().lastInsertRowid,
  );
}

function assertUpgradedTables(db: NonNullable<ReturnType<typeof initDb>['db']>) {
  const tables = tablesOf(db);
  assert.equal(
    tables.length,
    FULL_CHAIN_TABLE_COUNT,
    `期望 60 表，实际 ${tables.length}：${tables.join(',')}`,
  );
  assert.equal(tables.includes('plugins'), false, '012 后 plugins 不存在');
  assert.equal(tables.includes('plugin_aggregate_bindings'), false, '012 后绑定表不存在');
  for (const table of ['host_plugins', 'host_plugin_versions', 'host_plugin_configs']) {
    assert.equal(tables.includes(table), true, `${table} 保留`);
  }
  assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check, 'ok');
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
  const rows = db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{
    version: string;
  }>;
  assert.equal(rows.length, MIGRATION_COUNT);
  assert.equal(rows[rows.length - 1].version, MIGRATION_LATEST);
}

test('schema 文档登记迁移链 001–018 与 L2 表（012 drop、013 显示名列、015 测速表）', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'schema-3.0.md'), 'utf8');
  for (const term of [
    '012_drop_l1_plugins.sql',
    '013_plugin_display_name.sql',
    '001–018',
    '### host_plugins',
  ]) {
    assert.ok(doc.includes(term), term);
  }
});

test('旧迁移集（001–009）面对现行库 fail-fast 不改库；010 checksum 漂移阻断；迁移集 13 个', (t) => {
  const dataDir = tempDir('m010-fail');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const created = initDb({ dataDir });
  created.db.close();
  const dbPath = path.join(dataDir, 'subdeck.db');
  const before = sha256File(dbPath);
  const oldDir = oldMigrationsDir(LEGACY_VERSIONS);
  t.after(() => fs.rmSync(oldDir, { recursive: true, force: true }));
  assert.throws(
    () => initDb({ dataDir, migrationsDir: oldDir }),
    (error: unknown) => error instanceof PlatformError && error.code === 'MIGRATION_FILE_MISSING',
  );
  assert.equal(sha256File(dbPath), before);
  const driftDir = oldMigrationsDir([...LEGACY_VERSIONS, '010']);
  t.after(() => fs.rmSync(driftDir, { recursive: true, force: true }));
  fs.appendFileSync(path.join(driftDir, '010_plugins.sql'), '\n-- checksum drift\n');
  assert.throws(
    () => initDb({ dataDir, migrationsDir: driftDir }),
    (error: unknown) => error instanceof PlatformError && error.code === 'CHECKSUM_MISMATCH',
  );
  assert.equal(sha256File(dbPath), before);
  const migrations = readMigrations(SQL_DIR);
  assert.equal(migrations.length, MIGRATION_COUNT);
  assert.equal(migrations[9].version, '010');
  assert.equal(migrations[9].name, 'plugins');
  assert.equal(migrations[11].version, '012');
  assert.equal(migrations[11].name, 'drop_l1_plugins');
  assert.equal(migrations[11].file, '012_drop_l1_plugins.sql');
  assertSql012Shape(migrations[11].sql);
  assert.equal(migrations[12].file, '013_plugin_display_name.sql');
  assert.equal(migrations[13].file, '014_ai_target_mappings.sql');
  const cliDir = tempDir('m010-cli');
  t.after(() => fs.rmSync(cliDir, { recursive: true, force: true }));
  const applied = applyMigrations({
    databasePath: path.join(cliDir, 'subdeck.db'),
    migrationsDir: SQL_DIR,
  });
  assert.equal(applied.applied.length, MIGRATION_COUNT);
});

test('恢复旧备份（001–009，无插件表/L2 表）：initDb 自动补 010–015 得到 60 表，公开输出回原文', async (t) => {
  const dataDir = tempDir('m012-restore');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const oldDir = oldMigrationsDir(LEGACY_VERSIONS);
  t.after(() => fs.rmSync(oldDir, { recursive: true, force: true }));
  const before = initDb({ dataDir, migrationsDir: oldDir });
  try {
    const ruleId = seedLegacyRule(before.db);
    before.db
      .prepare(
        `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, rule_policies, options, config, enabled, hidden, revision, created_at, updated_at)
         VALUES ('m012r-agg', '旧聚合', 'rules', '', ?, '{}', '{}', '{}', 1, 0, 1, '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z')`,
      )
      .run(JSON.stringify([Number(ruleId)]));
  } finally {
    before.db.close();
  }
  const backupRoot = tempDir('oldbackup');
  t.after(() => fs.rmSync(backupRoot, { recursive: true, force: true }));
  const backupDir = path.join(backupRoot, 'bundle');
  createBackup({ dataDir, backupDir, appVersion: '4.23.0' });
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8')) as {
    table_count: number;
  };
  assert.equal(manifest.table_count, tablesAt('009'));
  const target = path.join(tempDir('oldrestore'), 'data');
  fs.mkdirSync(target, { recursive: true });
  restoreBackup({ backupDir, dataDir: target, force: true });
  const restored = initDb({ dataDir: target });
  try {
    assert.deepEqual(
      restored.applied.map((item) => item.version),
      MIGRATION_VERSIONS.slice(9),
    );
    assert.equal(restored.skipped.length, MIGRATION_VERSIONS.indexOf('010'));
    assertUpgradedTables(restored.db as never);
    const app = await buildRestoredApp(restored.db as never, target);
    try {
      const res = await app.inject({ method: 'GET', url: '/rules/proxy/m012r-agg' });
      assert.equal(res.statusCode, 200, res.payload);
      assert.match(res.payload, /old\.example\.test/, '旧备份内容经 010–012 链后公开输出仍为原文');
    } finally {
      await app.close();
    }
  } finally {
    restored.db.close();
    fs.rmSync(path.dirname(target), { recursive: true, force: true });
  }
});

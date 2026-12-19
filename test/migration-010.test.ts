/*
 * D-AC-12：迁移 010 幂等/约束/级联、schema 文档同步、备份恢复（新/旧备份）、
 * 回滚说明与旧迁移集 fail-fast。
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
  createPluginContext,
  installOfficial,
  nextIp,
  validPackage,
} from './helpers/plugin-fixtures.ts';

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
  assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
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

test('迁移 010 应用与幂等：旧库只应用 010、新表为空、约束/索引/外键与 schema 文档一致', (t) => {
  const dataDir = tempDir('m010');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const oldDir = oldMigrationsDir(['001', '002', '003', '004', '005', '006', '007', '008', '009']);
  t.after(() => fs.rmSync(oldDir, { recursive: true, force: true }));
  const before = initDb({ dataDir, migrationsDir: oldDir });
  try {
    assert.equal(tablesOf(before.db).length, 56);
    before.db
      .prepare(
        `INSERT INTO aggregates (slug, name, kind, collection, rule_ids, rule_policies, options, config, enabled, hidden, revision, created_at, updated_at)
         VALUES ('m010-agg', '旧聚合', 'rules', '', '[]', '{}', '{}', '{}', 1, 0, 1, '2026-12-18T00:00:00.000Z', '2026-12-18T00:00:00.000Z')`,
      )
      .run();
    before.db.prepare("INSERT INTO settings (key, value) VALUES ('m010_probe', 'keep-me')").run();
  } finally {
    before.db.close();
  }
  const upgraded = initDb({ dataDir });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => item.version),
      ['010', '011'],
    );
    assert.deepEqual(
      upgraded.skipped.map((item) => item.version),
      ['001', '002', '003', '004', '005', '006', '007', '008', '009'],
    );
    const tables = tablesOf(upgraded.db);
    assert.equal(tables.length, 61);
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
      .get() as { value: string };
    assert.equal(probe.value, 'keep-me');
    assertPluginSchema(upgraded.db);
  } finally {
    upgraded.db.close();
  }
  const again = initDb({ dataDir });
  try {
    assert.deepEqual(again.applied, []);
    assert.equal(again.skipped.length, 11);
  } finally {
    again.db.close();
  }
});

test('schema 文档登记 010 与插件表', () => {
  const doc = fs.readFileSync(path.join(ROOT, 'docs', 'schema-3.0.md'), 'utf8');
  for (const term of [
    '### plugins',
    '### plugin_aggregate_bindings',
    '010_plugins.sql',
    '001–011',
  ]) {
    assert.ok(doc.includes(term), term);
  }
});

test('旧迁移集（001–009）面对 010 库 fail-fast 不改库；010 checksum 漂移阻断', (t) => {
  const dataDir = tempDir('m010-fail');
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const created = initDb({ dataDir });
  created.db.close();
  const dbPath = path.join(dataDir, 'subdeck.db');
  const before = sha256File(dbPath);
  const oldDir = oldMigrationsDir(['001', '002', '003', '004', '005', '006', '007', '008', '009']);
  t.after(() => fs.rmSync(oldDir, { recursive: true, force: true }));
  assert.throws(
    () => initDb({ dataDir, migrationsDir: oldDir }),
    (error: unknown) => error instanceof PlatformError && error.code === 'MIGRATION_FILE_MISSING',
  );
  assert.equal(sha256File(dbPath), before);
  const driftDir = oldMigrationsDir([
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
  ]);
  t.after(() => fs.rmSync(driftDir, { recursive: true, force: true }));
  fs.appendFileSync(path.join(driftDir, '010_plugins.sql'), '\n-- checksum drift\n');
  assert.throws(
    () => initDb({ dataDir, migrationsDir: driftDir }),
    (error: unknown) => error instanceof PlatformError && error.code === 'CHECKSUM_MISMATCH',
  );
  assert.equal(sha256File(dbPath), before);
  const migrations = readMigrations(SQL_DIR);
  assert.equal(migrations.length, 11);
  assert.equal(migrations[9].version, '010');
  assert.equal(migrations[9].name, 'plugins');
  const cliDir = tempDir('m010-cli');
  t.after(() => fs.rmSync(cliDir, { recursive: true, force: true }));
  const applied = applyMigrations({
    databasePath: path.join(cliDir, 'subdeck.db'),
    migrationsDir: SQL_DIR,
  });
  assert.equal(applied.applied.length, 11);
});

test('约束/级联：聚合唯一绑定、插件与聚合删除级联、删除聚合插件保持状态；存储不新增 DATA_DIR 文件', async (t) => {
  const ctx = await createPluginContext(t);
  const a = await ctx.createAggregate({ ruleType: 'proxy' });
  const b = await ctx.createAggregate({ ruleType: 'proxy' });
  const c = await ctx.createAggregate({ ruleType: 'proxy' });
  const dataEntriesBefore = fs.readdirSync(ctx.dataDir).sort();
  const install = await ctx.install(
    {
      ...validPackage('export default () => { throw new Error("x"); };', { id: 'zz-m010-bad' }),
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  assert.equal(install.statusCode, 201);
  await installOfficial(ctx, [a.aggregateId, b.aggregateId]);
  await ctx.request('POST', '/api/v1/plugins/rules-append-example/actions/test', {
    body: { content: 'DOMAIN,x.example,PROXY\n' },
    remoteAddress: nextIp(),
  });
  assert.throws(() =>
    ctx.db
      .prepare(
        "INSERT INTO plugin_aggregate_bindings (aggregate_id, plugin_id, created_at) VALUES (?, 'zz-m010-bad', '2026-12-18T00:00:00.000Z')",
      )
      .run(a.aggregateId),
  );
  const boundBad = await ctx.bind('zz-m010-bad', [c.aggregateId]);
  assert.equal(boundBad.statusCode, 200, boundBad.payload);
  await ctx.enable('zz-m010-bad', true);
  for (let index = 0; index < 3; index += 1) await ctx.publicGet(`/rules/proxy/${c.slug}`);
  ctx.db.prepare('DELETE FROM aggregates WHERE id = ?').run(c.aggregateId);
  assertCascadeAfterDelete(ctx, dataEntriesBefore);
});

function assertCascadeAfterDelete(
  ctx: Awaited<ReturnType<typeof createPluginContext>>,
  before: string[],
) {
  const bindings = ctx.db
    .prepare('SELECT aggregate_id FROM plugin_aggregate_bindings WHERE plugin_id = ?')
    .all('zz-m010-bad');
  assert.equal(bindings.length, 0);
  const plugin = ctx.db
    .prepare('SELECT enabled, auto_disabled FROM plugins WHERE id = ?')
    .get('zz-m010-bad') as { enabled: number; auto_disabled: number };
  assert.equal(Number(plugin.enabled), 0);
  assert.equal(Number(plugin.auto_disabled), 1);
  ctx.db.prepare("DELETE FROM plugins WHERE id = 'rules-append-example'").run();
  const remaining = ctx.db
    .prepare(
      "SELECT COUNT(*) AS n FROM plugin_aggregate_bindings WHERE plugin_id = 'rules-append-example'",
    )
    .get() as { n: number };
  assert.equal(remaining.n, 0);
  const after = fs.readdirSync(ctx.dataDir).sort();
  const allowed = new Set(['secret.key', 'subdeck.db', 'subdeck.db-wal', 'subdeck.db-shm']);
  for (const entry of after) assert.equal(allowed.has(entry), true, `DATA_DIR 额外文件：${entry}`);
  assert.ok(before.every((entry) => after.includes(entry)));
  assert.equal(ctx.db.prepare('PRAGMA foreign_key_check').all().length, 0);
  assert.equal(ctx.activePids.size, 0);
}

function assertRestoredState(db: {
  prepare(sql: string): { all(): Array<Record<string, unknown>>; get(): unknown };
}) {
  const rows = db
    .prepare(
      'SELECT id, version, enabled, auto_disabled, last_error_category, source FROM plugins ORDER BY id',
    )
    .all() as Array<Record<string, unknown>>;
  assert.deepEqual(
    rows.map((row) => row.id),
    ['rules-append-example', 'zz-bak-bad'],
  );
  const badRow = rows.find((row) => row.id === 'zz-bak-bad') as Record<string, unknown>;
  assert.equal(Number(badRow.enabled), 0);
  assert.equal(Number(badRow.auto_disabled), 1);
  assert.equal(badRow.last_error_category, 'crash');
  const bindings = db.prepare('SELECT COUNT(*) AS n FROM plugin_aggregate_bindings').get() as {
    n: number;
  };
  assert.equal(Number(bindings.n), 2);
  assert.equal(
    (db.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check,
    'ok',
  );
}

test('备份/恢复新库往返：插件/绑定/状态保留、归档 4 项、恢复后公开输出生效', async (t) => {
  const ctx = await createPluginContext(t);
  const good = await ctx.createAggregate({ ruleType: 'proxy' });
  const bad = await ctx.createAggregate({ ruleType: 'proxy' });
  await installOfficial(ctx, [good.aggregateId]);
  const fail = await ctx.install(
    {
      ...validPackage('export default () => { throw new Error("x"); };', { id: 'zz-bak-bad' }),
      acknowledgeRisk: true,
    },
    { remoteAddress: nextIp() },
  );
  assert.equal(fail.statusCode, 201);
  await ctx.bind('zz-bak-bad', [bad.aggregateId]);
  await ctx.enable('zz-bak-bad', true);
  for (let index = 0; index < 3; index += 1) await ctx.publicGet(`/rules/proxy/${bad.slug}`);
  const transformedGood = await ctx.publicGet(`/rules/proxy/${good.slug}`);
  const backupRoot = tempDir('newbackup');
  t.after(() => fs.rmSync(backupRoot, { recursive: true, force: true }));
  const backupDir = path.join(backupRoot, 'bundle');
  createBackup({ dataDir: ctx.dataDir, backupDir, appVersion: '4.23.0' });
  const entries = fs.readdirSync(backupDir).sort();
  assert.deepEqual(entries, ['SHA256SUMS', 'manifest.json', 'secret.key', 'subdeck.db']);
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8')) as {
    table_count: number;
    row_counts: Record<string, number>;
    integrity: { integrity: string };
  };
  assert.equal(manifest.table_count, 61);
  assert.equal(manifest.row_counts.plugins, 2);
  assert.equal(manifest.row_counts.plugin_aggregate_bindings, 2);
  assert.equal(manifest.integrity.integrity, 'ok');
  const target = path.join(tempDir('restored'), 'data');
  fs.mkdirSync(target, { recursive: true });
  restoreBackup({ backupDir, dataDir: target, force: true });
  const restored = initDb({ dataDir: target });
  try {
    assert.deepEqual(restored.applied, []);
    assert.equal(restored.skipped.length, 11);
    assertRestoredState(restored.db as never);
    const app = await buildRestoredApp(restored.db as never, target);
    try {
      const res = await app.inject({ method: 'GET', url: `/rules/proxy/${good.slug}` });
      assert.equal(res.statusCode, 200);
      assert.equal(res.payload, transformedGood.body);
      assert.equal(res.headers.etag, transformedGood.headers.etag);
    } finally {
      await app.close();
    }
  } finally {
    restored.db.close();
    fs.rmSync(path.dirname(target), { recursive: true, force: true });
  }
});

test('恢复旧备份（001–009，无插件表）：initDb 自动补 010 得到空插件，公开输出回原文', async (t) => {
  const ctx = await createPluginContext(t);
  const agg = await ctx.createAggregate({ ruleType: 'proxy' });
  const base = await ctx.publicGet(`/rules/proxy/${agg.slug}`);
  await ctx.app.close?.();
  ctx.db.prepare('DROP TABLE host_plugin_configs').run();
  ctx.db.prepare('DROP TABLE host_plugin_versions').run();
  ctx.db.prepare('DROP TABLE host_plugins').run();
  ctx.db.prepare('DROP TABLE plugin_aggregate_bindings').run();
  ctx.db.prepare('DROP TABLE plugins').run();
  ctx.db.prepare("DELETE FROM schema_migrations WHERE version IN ('010', '011')").run();
  const backupRoot = tempDir('oldbackup');
  t.after(() => fs.rmSync(backupRoot, { recursive: true, force: true }));
  const backupDir = path.join(backupRoot, 'bundle');
  createBackup({ dataDir: ctx.dataDir, backupDir, appVersion: '4.23.0' });
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8')) as {
    table_count: number;
  };
  assert.equal(manifest.table_count, 56);
  const target = path.join(tempDir('oldrestore'), 'data');
  fs.mkdirSync(target, { recursive: true });
  restoreBackup({ backupDir, dataDir: target, force: true });
  const restored = initDb({ dataDir: target });
  try {
    assert.deepEqual(
      restored.applied.map((item) => item.version),
      ['010', '011'],
    );
    assert.equal(restored.skipped.length, 9);
    for (const table of ['plugins', 'plugin_aggregate_bindings']) {
      const count = restored.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
        n: number;
      };
      assert.equal(Number(count.n), 0);
    }
    assert.equal(restored.db.prepare('PRAGMA foreign_key_check').all().length, 0);
    const app = await buildRestoredApp(restored.db as never, target);
    try {
      const res = await app.inject({ method: 'GET', url: `/rules/proxy/${agg.slug}` });
      assert.equal(res.statusCode, 200);
      assert.equal(res.payload, base.body);
      assert.equal(res.headers.etag, base.headers.etag);
    } finally {
      await app.close();
    }
  } finally {
    restored.db.close();
    fs.rmSync(path.dirname(target), { recursive: true, force: true });
  }
});

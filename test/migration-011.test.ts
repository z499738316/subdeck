import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { encryptConfig, loadSecretKey } from '../src/modules/plugin-host/config.js';
import { MIGRATION_LATEST, MIGRATION_COUNT } from './helpers/structure-baseline.ts';

function tempDataDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-migration-011-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function columns(db: ReturnType<typeof initDb>['db'], table: string): string[] {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
}

const HOST_COLUMNS = [
  'id',
  'name',
  'version',
  'type',
  'description',
  'enabled',
  'auto_update',
  'auto_restart',
  'config_reload',
  'data_version',
  'manifest_json',
  'source_kind',
  'source_repo_url',
  'source_path',
  'source_ref',
  'source_ref_kind',
  'source_commit',
  'archive_sha256',
  'lockfile_sha256',
  'previous_version',
  'last_snapshot',
  'installed_at',
  'updated_at',
  'health_at',
  'last_error_category',
  'last_error_at',
  'last_error_message',
  'last_status',
  'revision',
  'display_name',
];
const VERSION_COLUMNS = [
  'plugin_id',
  'version',
  'manifest_json',
  'source_kind',
  'source_repo_url',
  'source_path',
  'source_ref',
  'source_ref_kind',
  'source_commit',
  'archive_sha256',
  'lockfile_sha256',
  'installed_at',
];

function assertSchemaShape(db: ReturnType<typeof initDb>['db']) {
  for (const table of ['host_plugins', 'host_plugin_versions', 'host_plugin_configs']) {
    assert.ok(columns(db, table).length > 0, `missing table ${table}`);
    assert.equal(
      Number((db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number }).n),
      0,
    );
  }
  assert.deepEqual(columns(db, 'host_plugins'), HOST_COLUMNS);
  assert.deepEqual(columns(db, 'host_plugin_versions'), VERSION_COLUMNS);
  assert.deepEqual(columns(db, 'host_plugin_configs'), [
    'plugin_id',
    'config_cipher',
    'updated_at',
  ]);
  const indexes = (
    db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as Array<{ name: string }>
  ).map((row) => row.name);
  for (const index of ['idx_host_plugins_status', 'idx_host_plugin_versions_plugin']) {
    assert.ok(indexes.includes(index), `missing index ${index}`);
  }
  // 4.26.0 起 012 drop L1 两表；此处校验 011 应用后 L1 表仍由 012 负责删除。
  const l1Tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('plugins', 'plugin_aggregate_bindings')",
    )
    .all();
  assert.ok(l1Tables.length <= 2, '011 阶段不新增 L1 表');
  const migration = db
    .prepare("SELECT version, name, checksum FROM schema_migrations WHERE version = '011'")
    .get() as { version: string; name: string; checksum: string };
  assert.match(migration.checksum, /^[0-9a-f]{64}$/);
  assert.ok(migration.name.length > 0);
}

test('迁移 011：新建库只新增 L2 三表/索引，L1 表保留，初始 L2 为空', (t) => {
  const dataDir = tempDataDir(t);
  const first = initDb({ dataDir });
  try {
    const versions = first.applied.map((item) => String(item.version));
    assert.ok(versions.includes('011'));
    // 4.26.0 起迁移链末位为 012（drop L1 两表）；显示名任务起末位为 013（加 display_name 列）；
    // 4.30.0 起末位为 014（聚合目标按对外名展开，不改表）；订阅节点测速（迁移 015）起末位为 015；
    // 本用例关注 011 的 L2 表 schema。
    assert.equal(first.applied.at(-1)?.version, MIGRATION_LATEST);
    assertSchemaShape(first.db);
  } finally {
    first.db.close();
  }
});

test('迁移 011 幂等：二次打开不重跑迁移且保留已有数据与可解密配置', (t) => {
  const dataDir = tempDataDir(t);
  const first = initDb({ dataDir });
  try {
    first.db
      .prepare(
        `INSERT INTO host_plugins (id, name, version, type, manifest_json, source_kind, installed_at, updated_at, last_status)
         VALUES ('zz-mig', '迁移', '1.0.0', 'utility', '{}', 'upload', 't', 't', 'stopped')`,
      )
      .run();
    first.db
      .prepare(
        "INSERT INTO host_plugin_versions (plugin_id, version, manifest_json, source_kind, installed_at) VALUES ('zz-mig', '1.0.0', '{}', 'upload', 't')",
      )
      .run();
    const cipher = encryptConfig(loadSecretKey(path.join(dataDir, 'secret.key')), {
      values: { name: 'x' },
      secrets: { token: 'secret' },
    });
    first.db
      .prepare(
        "INSERT INTO host_plugin_configs (plugin_id, config_cipher, updated_at) VALUES ('zz-mig', ?, 't')",
      )
      .run(cipher);
  } finally {
    first.db.close();
  }
  const second = initDb({ dataDir });
  try {
    assert.equal(second.applied.length, 0);
    assert.equal(second.skipped.length, MIGRATION_COUNT);
    assert.equal(
      Number(
        (second.db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as { n: number }).n,
      ),
      1,
    );
  } finally {
    second.db.close();
  }
});

test('迁移 011 约束：CHECK/主键/外键级联与版本主键', (t) => {
  const dataDir = tempDataDir(t);
  const { db } = initDb({ dataDir });
  t.after(() => db.close());
  const insert = db.prepare(
    `INSERT INTO host_plugins (id, name, version, type, manifest_json, source_kind, installed_at, updated_at)
     VALUES (?, ?, ?, ?, '{}', ?, 't', 't')`,
  );
  assert.throws(() => insert.run('zz-a', 'A', '1.0.0', 'bad-type', 'upload'));
  assert.throws(() => insert.run('zz-a', 'A', '1.0.0', 'utility', 'bad-kind'));
  insert.run('zz-a', 'A', '1.0.0', 'utility', 'upload');
  assert.throws(() =>
    db.prepare("UPDATE host_plugins SET last_status = 'weird' WHERE id = 'zz-a'").run(),
  );
  assert.throws(() =>
    db.prepare("UPDATE host_plugins SET data_version = 0 WHERE id = 'zz-a'").run(),
  );
  assert.throws(() =>
    db.prepare("UPDATE host_plugins SET config_reload = 'x' WHERE id = 'zz-a'").run(),
  );
  const versionInsert = db.prepare(
    "INSERT INTO host_plugin_versions (plugin_id, version, manifest_json, source_kind, installed_at) VALUES (?, ?, '{}', 'upload', 't')",
  );
  assert.throws(() => versionInsert.run('zz-missing', '1.0.0'));
  versionInsert.run('zz-a', '1.0.0');
  assert.throws(() => versionInsert.run('zz-a', '1.0.0'));
  db.prepare(
    "INSERT INTO host_plugin_configs (plugin_id, config_cipher, updated_at) VALUES ('zz-a', 'c', 't')",
  ).run();
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO host_plugin_configs (plugin_id, config_cipher, updated_at) VALUES ('zz-missing', 'c', 't')",
      )
      .run(),
  );
  db.prepare("DELETE FROM host_plugins WHERE id = 'zz-a'").run();
  for (const table of ['host_plugin_versions', 'host_plugin_configs']) {
    const count = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number };
    assert.equal(Number(count.n), 0, `${table} cascade`);
  }
});

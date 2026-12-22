/*
 * 迁移 013（plugin_display_name，AC-11）：
 * - 空库首启：迁移链 001–013 全应用（applied=13），display_name 可空列在 host_plugins 末位、
 *   无默认值不回填，表集合与 4.26.2（001–012）一致（只加列不加表）；
 * - 存量库升级：模拟已应用 001–012 的库（drop 列 + 删记录），二次 initDb 只应用 013，
 *   既有行 display_name 为空、其余数据不动；
 * - 幂等：再次打开 applied=0 / skipped=13。
 * 一律临时 DATA_DIR（700），不碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';

function tempDataDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-migration-013-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function columnsOf(db: ReturnType<typeof initDb>['db'], table: string): string[] {
  return (db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string }>).map(
    (row) => row.name,
  );
}

test('迁移 013：空库首启应用 14 个迁移，host_plugins 末位可空列 display_name，表集合不变', (t) => {
  const dataDir = tempDataDir(t);
  const first = initDb({ dataDir });
  try {
    const versions = first.applied.map((item) => String(item.version));
    assert.deepEqual(versions, [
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
    ]);
    // 4.30.0 起链末位为 014（聚合目标按对外名展开，不改表）；013 为倒数第二位。
    assert.equal(first.applied.at(-2)?.version, '013');
    assert.equal(first.applied.at(-2)?.name, 'plugin_display_name');
    const columns = columnsOf(first.db, 'host_plugins');
    assert.equal(columns.at(-1), 'display_name');
    const info = first.db.prepare('PRAGMA table_info(host_plugins)').all() as Array<{
      name: string;
      type: string;
      notnull: number;
      dflt_value: string | null;
    }>;
    const column = info.find((entry) => entry.name === 'display_name');
    assert.ok(column, 'display_name 列必须存在');
    assert.equal(column.type.toUpperCase(), 'TEXT');
    assert.equal(column.notnull, 0, '必须可空（不加 NOT NULL）');
    assert.equal(column.dflt_value, null, '不得设默认值、不回填');
    // 只加列不加表：表集合与迁移 001–012（4.26.2）一致。
    const tables = first.db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name != 'schema_migrations' ORDER BY name",
      )
      .all()
      .map((row) => String((row as { name: string }).name));
    assert.equal(tables.length, 58);
    const migration = first.db
      .prepare("SELECT version, name, checksum FROM schema_migrations WHERE version = '013'")
      .get() as { version: string; name: string; checksum: string };
    assert.match(migration.checksum, /^[0-9a-f]{64}$/);
    assert.equal(migration.name, 'plugin_display_name');
  } finally {
    first.db.close();
  }
});

test('迁移 013：存量库（001–012 + 已有行）只应用 013/014，既有行 display_name 为空', (t) => {
  const dataDir = tempDataDir(t);
  const seeded = initDb({ dataDir });
  try {
    seeded.db.exec('ALTER TABLE host_plugins DROP COLUMN display_name');
    // 回退到 012 形态：014 不改表（仅改写 aggregates.config），删记录即为精确 012 态。
    seeded.db.prepare("DELETE FROM schema_migrations WHERE version IN ('013', '014')").run();
    seeded.db
      .prepare(
        `INSERT INTO host_plugins (id, name, version, type, manifest_json, source_kind, installed_at, updated_at, last_status)
         VALUES ('zz-mig013', '迁移前插件', '1.2.3', 'utility', '{}', 'upload', 't0', 't0', 'stopped')`,
      )
      .run();
  } finally {
    seeded.db.close();
  }
  const upgraded = initDb({ dataDir });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => String(item.version)),
      ['013', '014'],
      '存量库只应用 013 与 014',
    );
    assert.equal(upgraded.skipped.length, 12);
    assert.deepEqual(columnsOf(upgraded.db, 'host_plugins').slice(-3), [
      'last_status',
      'revision',
      'display_name',
    ]);
    const row = upgraded.db
      .prepare('SELECT name, version, display_name FROM host_plugins WHERE id = ?')
      .get('zz-mig013') as { name: string; version: string; display_name: string | null };
    assert.equal(row.name, '迁移前插件');
    assert.equal(row.version, '1.2.3');
    assert.equal(row.display_name, null, '既有行显示名为空');
  } finally {
    upgraded.db.close();
  }
  const second = initDb({ dataDir });
  try {
    assert.equal(second.applied.length, 0);
    assert.equal(second.skipped.length, 14, '二次启动幂等');
    const row = second.db
      .prepare('SELECT display_name FROM host_plugins WHERE id = ?')
      .get('zz-mig013') as { display_name: string | null };
    assert.equal(row.display_name, null);
  } finally {
    second.db.close();
  }
});

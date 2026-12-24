import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { createFixture, removeDir, sha256File, tableCounts } from './fixtures/2.10.2/seed.ts';
import { COPY_ORDER } from '../src/platform/migrator/mapping.js';
import { RESET_TABLES } from '../src/platform/migrator/plan.js';
import { CIPHERTEXT_COLUMNS, SETTINGS_CIPHERTEXT_KEYS } from '../src/platform/crypto.js';
import { FULL_CHAIN_TABLE_COUNT } from './helpers/structure-baseline.ts';

/*
 * B2-AC-03：2.10.2→3.0 迁移器预检、ETL 保留、未知表/列阻断、JSON 分类、
 * 幂等/不同源、失败不发布、app_meta 与报告脱敏。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_PATH = path.join(REPO_ROOT, 'dist', 'scripts', 'migrate-2.10.2-to-3.0.js');

type RunCliOptions = { cwd?: string; encoding?: 'utf8' };
type Fixture = { dir: string; dbPath: string; keyPath: string };

function makeTempDir(prefix = 'subdeck-b2-migrator-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(args: string[], options: RunCliOptions = {}) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    encoding: 'utf8',
    cwd: REPO_ROOT,
    ...options,
  });
}

function migrateArgs(fixture: Fixture, dataDir: string, extra: string[] = []) {
  return [
    '--source-db',
    fixture.dbPath,
    '--key-file',
    fixture.keyPath,
    '--data-dir',
    dataDir,
    ...extra,
  ];
}

function withDb<T>(
  dbPath: string,
  fn: (db: Database) => T,
  { readOnly = false }: { readOnly?: boolean } = {},
): T {
  const db = readOnly ? new Database(dbPath, { readOnly: true }) : new Database(dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function tableExists(db: Database, table: string) {
  return Boolean(
    db.prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?").get(table),
  );
}

function columnValues(db: Database, sql: string, params: readonly string[] = []) {
  return db
    .prepare(sql)
    .all(...params)
    .map((row) => String(Object.values(row)[0]))
    .sort();
}

function collectSets(dbPath: string) {
  return withDb(
    dbPath,
    (db) => ({
      resourceSlugs: columnValues(db, 'SELECT slug FROM resources'),
      aggregateSlugs: columnValues(db, 'SELECT slug FROM aggregates'),
      tokenHashes: columnValues(
        db,
        'SELECT token_hash FROM hosts UNION ALL SELECT token_hash FROM mcp_tokens',
      ),
      subscriptionNames: columnValues(
        db,
        'SELECT name FROM subscription_states UNION ALL SELECT name FROM subscription_access_tokens',
      ),
      monitorTargets: columnValues(
        db,
        'SELECT target_cipher FROM service_monitors UNION ALL SELECT target_summary_cipher FROM service_monitors',
      ),
      ciphertexts: CIPHERTEXT_COLUMNS.filter(({ table }) => tableExists(db, table))
        .flatMap(({ table, column }) =>
          columnValues(db, `SELECT "${column}" FROM "${table}" WHERE "${column}" <> ''`),
        )
        .sort(),
      settingsCiphertexts: columnValues(
        db,
        `SELECT value FROM settings WHERE key IN (${SETTINGS_CIPHERTEXT_KEYS.map(() => '?').join(', ')}) AND value <> ''`,
        SETTINGS_CIPHERTEXT_KEYS,
      ),
    }),
    { readOnly: true },
  );
}

function safeRemove(dirPath: string) {
  removeDir(dirPath);
}

function assertMigratedTarget(
  dbPath: string,
  fixture: Fixture,
  sourceCounts: Record<string, number>,
  sourceBefore: string,
) {
  assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);
  withDb(dbPath, (db) => {
    const integrity = db.prepare('PRAGMA integrity_check').get();
    assert.ok(integrity);
    assert.equal(integrity.integrity_check, 'ok');
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length, 0);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((row) => row.name);
    assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT);
    assert.equal(tables.includes('family_services'), false);
    for (const table of COPY_ORDER) {
      const countRow = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
      assert.ok(countRow);
      assert.equal(countRow.count, sourceCounts[table], table);
    }
    for (const table of RESET_TABLES) {
      const resetRow = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
      assert.ok(resetRow);
      assert.equal(resetRow.count, 0, table);
    }
    const auditRow = db.prepare('SELECT COUNT(*) AS count FROM audit_logs').get();
    assert.ok(auditRow);
    assert.equal(auditRow.count, sourceCounts.audit_logs);
    const meta = Object.fromEntries(
      db
        .prepare('SELECT key, value FROM app_meta')
        .all()
        .map((row) => [row.key, row.value]),
    );
    assert.equal(meta.schema_origin, 'migrated-2.10.2');
    assert.equal(meta.source_sha256, sourceBefore);
    assert.equal(meta.baseline_version, '001');
    assert.match(meta.migrated_at, /^\d{4}-\d{2}-\d{2}T/);
  });
  assert.deepEqual(collectSets(dbPath), collectSets(fixture.dbPath));
}

function assertReport(reportPath: string, fixture: Fixture) {
  assert.equal(fs.statSync(reportPath).mode & 0o777, 0o600);
  const reportText = fs.readFileSync(reportPath, 'utf8');
  assert.equal(reportText.includes(fixture.dir), false);
  assert.equal(reportText.includes('fixture-sentinel-value'), false);
  assert.equal(reportText.includes('fixture-ai-api-key-sentinel'), false);
  const report = JSON.parse(reportText);
  assert.equal(Object.keys(report.mapping).length, 41);
  assert.equal(report.status, 'migrated');
}

test('成功迁移：目标完整、源不变、不写 key、集合与计数一致', (t) => {
  const fixture = createFixture();
  const target = makeTempDir();
  const reportPath = path.join(makeTempDir(), 'report.json');
  t.after(() => {
    safeRemove(fixture.dir);
    safeRemove(target);
    safeRemove(path.dirname(reportPath));
  });
  const sourceBefore = sha256File(fixture.dbPath);
  const sourceCounts = withDb(fixture.dbPath, (db) => tableCounts(db), { readOnly: true });
  const result = runCli(migrateArgs(fixture, target, ['--report', reportPath]));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /status=migrated/);
  assert.equal(sha256File(fixture.dbPath), sourceBefore);
  assert.equal(fs.existsSync(`${fixture.dbPath}-wal`), false);
  assert.equal(fs.existsSync(path.join(target, 'secret.key')), false);
  assertMigratedTarget(path.join(target, 'subdeck.db'), fixture, sourceCounts, sourceBefore);
  assertReport(reportPath, fixture);
});

test('幂等：同源重复迁移退出 0 且不重复写；不同源指向已迁移目标退出 1', (t) => {
  const fixture = createFixture();
  const other = createFixture();
  const target = makeTempDir();
  t.after(() => {
    safeRemove(fixture.dir);
    safeRemove(other.dir);
    safeRemove(target);
  });
  assert.equal(runCli(migrateArgs(fixture, target)).status, 0);
  const dbPath = path.join(target, 'subdeck.db');
  const before = sha256File(dbPath);
  const second = runCli(migrateArgs(fixture, target));
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /status=already_migrated/);
  assert.equal(sha256File(dbPath), before);
  const different = runCli(migrateArgs(other, target));
  assert.equal(different.status, 1);
  assert.match(different.stderr, /另一个源库/);
  assert.equal(sha256File(dbPath), before);
});

test('目标拒绝覆盖：非空目录与已有非迁移数据库', (t) => {
  const fixture = createFixture();
  const nonEmpty = makeTempDir();
  fs.writeFileSync(path.join(nonEmpty, 'keep.txt'), 'x');
  const withDbTarget = makeTempDir();
  fs.copyFileSync(fixture.dbPath, path.join(withDbTarget, 'subdeck.db'));
  t.after(() => {
    safeRemove(fixture.dir);
    safeRemove(nonEmpty);
    safeRemove(withDbTarget);
  });
  const first = runCli(migrateArgs(fixture, nonEmpty));
  assert.equal(first.status, 1);
  assert.match(first.stderr, /目标目录非空/);
  assert.equal(fs.existsSync(path.join(nonEmpty, 'subdeck.db')), false);
  const second = runCli(migrateArgs(fixture, withDbTarget));
  assert.equal(second.status, 1);
  assert.match(second.stderr, /拒绝覆盖/);
});

function mutateFixture(fixture: Fixture, statements: string[]) {
  withDb(fixture.dbPath, (db) => {
    db.exec('PRAGMA foreign_keys = OFF');
    for (const statement of statements) db.exec(statement);
  });
}

test('未知源表/列：失败并报告表/列（不回显值）', (t) => {
  const fixture = createFixture();
  mutateFixture(fixture, ['CREATE TABLE legacy_extra (id INTEGER PRIMARY KEY)']);
  const targetA = path.join(makeTempDir(), 'new-target');
  const columnFixture = createFixture();
  mutateFixture(columnFixture, ["ALTER TABLE settings ADD COLUMN extra TEXT NOT NULL DEFAULT ''"]);
  const targetB = path.join(makeTempDir(), 'new-target');
  t.after(() => {
    safeRemove(fixture.dir);
    safeRemove(columnFixture.dir);
    safeRemove(path.dirname(targetA));
    safeRemove(path.dirname(targetB));
  });
  const tableResult = runCli(migrateArgs(fixture, targetA));
  assert.equal(tableResult.status, 1);
  assert.match(tableResult.stderr, /legacy_extra/);
  assert.equal(fs.existsSync(targetA), false);
  const columnResult = runCli(migrateArgs(columnFixture, targetB));
  assert.equal(columnResult.status, 1);
  assert.match(columnResult.stderr, /settings/);
  assert.match(columnResult.stderr, /extra/);
  assert.equal(fs.existsSync(targetB), false);
});

test('JSON 分类：资产失败阻断且不发布；派生失败重置并计数', (t) => {
  const broken = createFixture();
  mutateFixture(broken, ["UPDATE resources SET ai_models = '{bad' WHERE id = 2"]);
  const targetA = path.join(makeTempDir(), 'blocked-target');
  const t1 = makeTempDir();
  const resetFixture = createFixture();
  mutateFixture(resetFixture, [
    "UPDATE mcp_tool_cache SET tools_json = '{bad'",
    "UPDATE hosts SET last_sample_json = '{bad' WHERE id = 1",
  ]);
  const targetB = makeTempDir();
  const reportPath = path.join(t1, 'report.json');
  t.after(() => {
    safeRemove(broken.dir);
    safeRemove(resetFixture.dir);
    safeRemove(t1);
    safeRemove(targetB);
    safeRemove(path.dirname(targetA));
  });
  const blocked = runCli(migrateArgs(broken, targetA));
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /resources/);
  assert.match(blocked.stderr, /ai_models/);
  assert.match(blocked.stderr, /ID 2/);
  assert.equal(blocked.stderr.includes('{bad'), false);
  assert.equal(fs.existsSync(path.join(targetA, 'subdeck.db')), false);
  assert.equal(fs.existsSync(targetA), false);

  const reset = runCli(migrateArgs(resetFixture, targetB, ['--report', reportPath]));
  assert.equal(reset.status, 0, reset.stderr);
  withDb(path.join(targetB, 'subdeck.db'), (db) => {
    const cacheRow = db.prepare('SELECT COUNT(*) AS count FROM mcp_tool_cache').get();
    assert.ok(cacheRow);
    assert.equal(cacheRow.count, 0);
    const hostRow = db.prepare('SELECT last_sample_json FROM hosts WHERE id = 1').get();
    assert.ok(hostRow);
    assert.equal(hostRow.last_sample_json, '');
  });
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.ok(report.derived_json.invalid >= 2);
  assert.ok(report.derived_json.byTable['hosts.last_sample_json'] >= 1);
  assert.ok(report.derived_json.byTable.mcp_tool_cache >= 1);
});

test('预检：-wal/-shm 与 key 缺失', (t) => {
  const fixture = createFixture();
  const target = makeTempDir();
  t.after(() => {
    safeRemove(fixture.dir);
    safeRemove(target);
  });
  const base = migrateArgs(fixture, target);
  const first = spawnSync(process.execPath, [CLI_PATH, ...base], { encoding: 'utf8' });
  assert.equal(first.status, 0);
  fs.writeFileSync(`${fixture.dbPath}-wal`, '');
  const wal = runCli(migrateArgs(fixture, target));
  assert.equal(wal.status, 1);
  assert.match(wal.stderr, /-wal/);
  fs.rmSync(`${fixture.dbPath}-wal`);
  const missing = spawnSync(
    process.execPath,
    [
      CLI_PATH,
      '--source-db',
      fixture.dbPath,
      '--key-file',
      '/nonexistent/key',
      '--data-dir',
      target,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /secret\.key/);
});

test('预检：源库存在 -journal 拒绝且目标不发布，清理后可迁移', (t) => {
  const fixture = createFixture();
  const target = makeTempDir();
  t.after(() => {
    safeRemove(fixture.dir);
    safeRemove(target);
  });
  const journal = `${fixture.dbPath}-journal`;
  fs.writeFileSync(journal, 'stale-journal');
  const blocked = runCli(migrateArgs(fixture, target));
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /-journal/);
  assert.equal(fs.existsSync(path.join(target, 'subdeck.db')), false);
  fs.rmSync(journal);
  const ok = runCli(migrateArgs(fixture, target));
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(fs.existsSync(journal), false);
});

test('预检：key 长度/不匹配与源符号链接', (t) => {
  const fixture = createFixture();
  const target = makeTempDir();
  const linkSource = path.join(makeTempDir(), 'source-link.db');
  fs.symlinkSync(fixture.dbPath, linkSource);
  const wrongKeyPath = path.join(makeTempDir(), 'wrong.key');
  fs.writeFileSync(wrongKeyPath, Buffer.alloc(32, 7), { mode: 0o600 });
  const shortKeyPath = path.join(makeTempDir(), 'short.key');
  fs.writeFileSync(shortKeyPath, Buffer.alloc(31, 1), { mode: 0o600 });
  t.after(() => {
    safeRemove(fixture.dir);
    safeRemove(target);
    safeRemove(path.dirname(linkSource));
    safeRemove(path.dirname(wrongKeyPath));
    safeRemove(path.dirname(shortKeyPath));
  });
  const short = spawnSync(
    process.execPath,
    [CLI_PATH, '--source-db', fixture.dbPath, '--key-file', shortKeyPath, '--data-dir', target],
    { encoding: 'utf8' },
  );
  assert.equal(short.status, 1);
  assert.match(short.stderr, /32 字节/);
  const wrong = spawnSync(
    process.execPath,
    [CLI_PATH, '--source-db', fixture.dbPath, '--key-file', wrongKeyPath, '--data-dir', target],
    { encoding: 'utf8' },
  );
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /不匹配/);
  assert.equal(wrong.stderr.includes(wrongKeyPath), false);
  const linked = spawnSync(
    process.execPath,
    [CLI_PATH, '--source-db', linkSource, '--key-file', fixture.keyPath, '--data-dir', target],
    { encoding: 'utf8' },
  );
  assert.equal(linked.status, 1);
  assert.match(linked.stderr, /符号链接/);
});

test('CLI：缺参/相对路径退出 2', () => {
  assert.equal(runCli([]).status, 2);
  const relative = runCli(['--source-db', 'a.db', '--key-file', 'b.key', '--data-dir', 'c']);
  assert.equal(relative.status, 2);
  const missing = runCli(['--source-db', '/tmp/a.db', '--key-file', '/tmp/b.key']);
  assert.equal(missing.status, 2);
});

test('CLI：dataDir 符号链接/禁用前缀退出 2，不创建目标', (t) => {
  const fixture = createFixture();
  const linkParent = makeTempDir();
  const realTarget = makeTempDir();
  const link = path.join(linkParent, 'target-link');
  fs.symlinkSync(realTarget, link);
  t.after(() => {
    safeRemove(fixture.dir);
    safeRemove(linkParent);
    safeRemove(realTarget);
  });
  const linked = runCli(migrateArgs(fixture, link));
  assert.equal(linked.status, 2);
  assert.match(linked.stderr, /符号链接/);
  assert.equal(fs.existsSync(path.join(realTarget, 'subdeck.db')), false);
  assert.equal(runCli(migrateArgs(fixture, '/data')).status, 2);
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  createFixture,
  listTables,
  openFixture,
  removeDir,
  sha256File,
} from './fixtures/2.10.2/seed.ts';
import { CIPHERTEXT_COLUMNS, SETTINGS_CIPHERTEXT_KEYS } from '../src/platform/crypto.js';
import { COPY_ORDER } from '../src/platform/migrator/mapping.js';
import { RESET_TABLES } from '../src/platform/migrator/plan.js';
import { FULL_CHAIN_TABLE_COUNT } from './helpers/structure-baseline.ts';

/*
 * B2-AC-06：脱敏 2.10.2 副本演练。夹具恰好 41 表、源 SHA 不变、
 * 复制/重置/审计计数一致、slug/Token 哈希/密文/订阅名/监控目标集合一致、
 * 夹具与测试不含真实值，临时目录 finally 清理。
 */
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATE_CLI = path.join(REPO_ROOT, 'dist', 'scripts', 'migrate-2.10.2-to-3.0.js');
const FIXTURE_DIR = path.join(REPO_ROOT, 'test', 'fixtures', '2.10.2');

function makeTempDir(prefix = 'subdeck-b2-drill-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function runCli(args: string[]) {
  return spawnSync(process.execPath, [MIGRATE_CLI, ...args], { encoding: 'utf8', cwd: REPO_ROOT });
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
  const db = openFixture(dbPath);
  try {
    return {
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
    };
  } finally {
    db.close();
  }
}

function countRows(db: Database, table: string) {
  const row = db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get();
  if (row === undefined) throw new Error(`统计 ${table} 行数失败`);
  return Number(row.count);
}

function integrityOf(db: Database) {
  const row = db.prepare('PRAGMA integrity_check').get();
  if (row === undefined) throw new Error('integrity_check 无结果行');
  return row.integrity_check;
}

function hostnames(text: string) {
  return [...text.matchAll(/https?:\/\/([^'"\s/]+)/g)].map((match) => match[1]);
}

function ipv4Addresses(text: string) {
  return [...text.matchAll(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g)].map((match) => match[0]);
}

test('脱敏 42 表副本：计数/集合/源 SHA/完整性/清理', (t) => {
  const fixture = createFixture();
  const target = makeTempDir();
  t.after(() => {
    removeDir(fixture.dir);
    removeDir(target);
    assert.equal(fs.existsSync(fixture.dir), false);
    assert.equal(fs.existsSync(target), false);
  });
  const sourceSha = sha256File(fixture.dbPath);
  const sourceDb = openFixture(fixture.dbPath);
  let sourceCounts;
  let sourceTables: string[];
  try {
    sourceTables = listTables(sourceDb);
    sourceCounts = Object.fromEntries(
      sourceTables.map((table) => [table, countRows(sourceDb, table)]),
    );
    assert.equal(sourceTables.length, 41);
    assert.equal(integrityOf(sourceDb), 'ok');
    assert.equal(sourceTables.includes('family_services'), true);
    assert.equal(sourceDb.prepare('PRAGMA table_info(resources)').all().length, 51);
  } finally {
    sourceDb.close();
  }
  const result = runCli([
    '--source-db',
    fixture.dbPath,
    '--key-file',
    fixture.keyPath,
    '--data-dir',
    target,
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(sha256File(fixture.dbPath), sourceSha);
  assert.equal(fs.existsSync(`${fixture.dbPath}-wal`), false);
  assert.equal(fs.existsSync(`${fixture.dbPath}-shm`), false);
  assert.equal(fs.existsSync(path.join(target, 'secret.key')), false);
  assert.deepEqual(collectSets(path.join(target, 'subdeck.db')), collectSets(fixture.dbPath));

  const targetDb = openFixture(path.join(target, 'subdeck.db'));
  try {
    assert.equal(integrityOf(targetDb), 'ok');
    assert.equal(targetDb.prepare('PRAGMA foreign_key_check').all().length, 0);
    const targetTables = listTables(targetDb);
    assert.equal(targetTables.length, FULL_CHAIN_TABLE_COUNT);
    assert.equal(targetTables.includes('family_services'), false);
    for (const table of COPY_ORDER)
      assert.equal(countRows(targetDb, table), sourceCounts[table], table);
    for (const table of RESET_TABLES) assert.equal(countRows(targetDb, table), 0, table);
    assert.equal(countRows(targetDb, 'audit_logs'), sourceCounts.audit_logs);
  } finally {
    targetDb.close();
  }
  const status = spawnSync('git', ['status', '--porcelain', 'data'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(status.stdout.trim(), '');
});

test('夹具与种子可重复生成，且不含真实域名/IP/密钥/生产路径', () => {
  const schema = fs.readFileSync(path.join(FIXTURE_DIR, 'schema.sql'), 'utf8');
  const seed = fs.readFileSync(path.join(FIXTURE_DIR, 'seed.ts'), 'utf8');
  assert.equal((schema.match(/^CREATE TABLE /gm) || []).length, 41);
  for (const text of [schema, seed]) {
    assert.equal(text.includes('.testdata'), false);
    assert.equal(/sk-[A-Za-z0-9]{10,}/.test(text), false);
    assert.equal(/hk_[A-Za-z0-9]{32,}/.test(text), false);
    assert.equal(/spt_[A-Za-z0-9]{32,}/.test(text), false);
    assert.equal(
      new RegExp(['BEGIN', '(RSA |EC |OPENSSH )?PRIVATE KEY'].join(' ')).test(text),
      false,
    );
    assert.equal(text.includes(['', 'data', 'myProject'].join('/')), false);
    assert.equal(text.includes(['', 'var', 'lib', ''].join('/')), false);
    assert.equal(text.includes(['', 'root', ''].join('/')), false);
  }
  for (const hostname of hostnames(seed)) {
    assert.equal(
      hostname === 'example.test' || hostname.endsWith('.example.test'),
      true,
      `非合成域名：${hostname}`,
    );
  }
  for (const address of ipv4Addresses(seed)) {
    assert.equal(address.startsWith('192.0.2.'), true, `非 TEST-NET 地址：${address}`);
  }
  const first = createFixture();
  const second = createFixture();
  try {
    assert.equal(listTables(openFixture(first.dbPath)).length, 41);
    assert.equal(listTables(openFixture(second.dbPath)).length, 41);
    assert.notEqual(sha256File(first.dbPath), sha256File(second.dbPath));
  } finally {
    removeDir(first.dir);
    removeDir(second.dir);
  }
});

test('复制表密文逐字节保留（逐值 SHA256 集合一致）', (t) => {
  const fixture = createFixture();
  const target = makeTempDir();
  t.after(() => {
    removeDir(fixture.dir);
    removeDir(target);
  });
  const result = runCli([
    '--source-db',
    fixture.dbPath,
    '--key-file',
    fixture.keyPath,
    '--data-dir',
    target,
  ]);
  assert.equal(result.status, 0, result.stderr);
  const db = new Database(path.join(target, 'subdeck.db'), { readOnly: true });
  try {
    const rows = db
      .prepare('SELECT payload_encrypted FROM resource_versions ORDER BY id')
      .all()
      .map((row) =>
        crypto.createHash('sha256').update(String(row.payload_encrypted)).digest('hex'),
      );
    const source = openFixture(fixture.dbPath);
    const sourceRows = source
      .prepare('SELECT payload_encrypted FROM resource_versions ORDER BY id')
      .all()
      .map((row) =>
        crypto.createHash('sha256').update(String(row.payload_encrypted)).digest('hex'),
      );
    source.close();
    assert.deepEqual(rows, sourceRows);
  } finally {
    db.close();
  }
});

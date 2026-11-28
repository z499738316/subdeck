// AC-04 失败注入：单资源建聚合失败 → token 不清/聚合不建、其他资源独立完成、
// marker 不写；重跑补齐且无重复。备份存在 0600 + integrity；备份失败零写入（子进程注入）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-publish-fail-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_MCP_SCHEDULER = '0';
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const { db } = await import('../src/db.js');
const { PUBLISH_CONVERSION_MARKER, runPublishConversionMigration } =
  await import('../src/db/migrations/publish-conversion.js');

function stamp() {
  return new Date().toISOString();
}

function insertRawResource(slug, name, token) {
  return Number(
    db
      .prepare(
        `INSERT INTO resources
          (slug, name, kind, behavior, format, interval, description, content,
           access_token, enabled, revision, created_at, updated_at)
         VALUES (?, ?, 'raw', 'classical', 'text', 86400, '', ?, ?, 1, 1, ?, ?)`,
      )
      .run(slug, name, JSON.stringify({ ok: true }), token, stamp(), stamp()).lastInsertRowid,
  );
}

function tokenOf(id) {
  return db.prepare('SELECT access_token FROM resources WHERE id = ?').get(id).access_token;
}

function autoAggregate(name) {
  return db.prepare("SELECT * FROM aggregates WHERE kind = 'file' AND name = ?").get(name);
}

function backupFiles() {
  return fs
    .readdirSync(dataDir)
    .filter((name) => name.startsWith('subdeck.db.bak-publish-') && !name.endsWith('.secret.key'))
    .map((name) => path.join(dataDir, name));
}

/** 初始 schema 建库也会跑一次空库迁移并留下备份；失败注入用例从干净备份集开始。 */
function cleanBackups() {
  for (const name of fs.readdirSync(dataDir)) {
    if (name.startsWith('subdeck.db.bak-publish-')) {
      fs.rmSync(path.join(dataDir, name), { force: true });
    }
  }
}

function integrityOf(file) {
  const copy = new Database(file, { readOnly: true });
  try {
    const row = copy.prepare('PRAGMA integrity_check').get();
    return String(Object.values(row)[0]);
  } finally {
    copy.close();
  }
}

const resourceA = insertRawResource('fail-raw-a', '失败资源', 'fail-token-a');
const resourceB = insertRawResource('fail-raw-b', '成功资源', 'fail-token-b');
cleanBackups();

test.after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('单资源 INSERT 失败：该资源 token 未清/无聚合，其他资源独立完成，marker 未写', () => {
  db.prepare('DELETE FROM settings WHERE key = ?').run(PUBLISH_CONVERSION_MARKER);
  db.exec(`
    CREATE TRIGGER inject_fail_before_insert
    BEFORE INSERT ON aggregates
    WHEN NEW.name = '失败资源 · 单资源'
    BEGIN
      SELECT RAISE(ABORT, 'injected aggregate failure');
    END;
  `);

  const result = runPublishConversionMigration({});
  assert.equal(result.failed, 1, JSON.stringify(result));
  assert.equal(result.created, 1);
  assert.equal(result.cleared, 1);

  assert.equal(tokenOf(resourceA), 'fail-token-a', '失败资源 token 必须保留');
  assert.equal(autoAggregate('失败资源 · 单资源'), undefined, '失败资源不得留下半聚合');
  assert.equal(tokenOf(resourceB) ?? '', '', '其他资源照常清空 token');
  const successAggregate = autoAggregate('成功资源 · 单资源');
  assert.ok(successAggregate);
  assert.equal(successAggregate.access_token, 'fail-token-b');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM settings WHERE key = ?').get(PUBLISH_CONVERSION_MARKER).n,
    0,
    '失败后不得写 marker',
  );

  // 备份：VACUUM INTO + 0600 + integrity ok，包含失败前两个资源。
  const backups = backupFiles();
  assert.equal(backups.length, 1, backups.join(','));
  assert.equal((fs.statSync(backups[0]).mode & 0o777).toString(8), '600');
  assert.equal(integrityOf(backups[0]), 'ok');
  const copy = new Database(backups[0], { readOnly: true });
  try {
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM resources').get().n, 2);
    assert.equal(
      copy.prepare('SELECT access_token FROM resources WHERE id = ?').get(resourceA).access_token,
      'fail-token-a',
    );
  } finally {
    copy.close();
  }
  const secretBackup = `${backups[0]}.secret.key`;
  if (fs.existsSync(secretBackup)) {
    assert.equal((fs.statSync(secretBackup).mode & 0o777).toString(8), '600');
  }
});

test('去掉触发器重跑：补齐失败资源、marker 写入、无重复聚合', () => {
  db.exec('DROP TRIGGER inject_fail_before_insert');
  const second = runPublishConversionMigration({});
  assert.equal(second.failed, 0, JSON.stringify(second));
  assert.equal(second.created, 1);
  assert.equal(tokenOf(resourceA) ?? '', '');
  assert.equal(tokenOf(resourceB) ?? '', '');
  const all = db
    .prepare("SELECT name, access_token FROM aggregates WHERE kind = 'file' ORDER BY id")
    .all();
  assert.deepEqual(
    all.map((row) => row.name),
    ['成功资源 · 单资源', '失败资源 · 单资源'],
    '每个资源恰 1 个自动聚合，顺序按资源 id',
  );
  assert.deepEqual(
    all.map((row) => row.access_token),
    ['fail-token-b', 'fail-token-a'],
  );
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM settings WHERE key = ?').get(PUBLISH_CONVERSION_MARKER).n,
    1,
  );
});

function runBackupFailureChild(runDir) {
  const script = `
import fs from 'node:fs';
import { Database } from 'node:sqlite';
const repo = ${JSON.stringify(repo)};
const dataDir = process.env.DATA_DIR;
const { db } = await import(repo + '/src/db.js');
for (const name of fs.readdirSync(dataDir)) {
  if (name.startsWith('subdeck.db.bak-publish-')) fs.rmSync(dataDir + '/' + name, { force: true });
}
const marker = 'publish_conversion_v1';
db.prepare('DELETE FROM settings WHERE key = ?').run(marker);
const at = new Date().toISOString();
const inserted = db.prepare(\`INSERT INTO resources
  (slug, name, kind, behavior, format, interval, description, content,
   access_token, enabled, revision, created_at, updated_at)
  VALUES ('backup-fail-raw', '备份失败资源', 'raw', 'classical', 'text', 86400, '', '{}',
          'backup-fail-token', 1, 1, ?, ?)\`).run(at, at);
const resourceId = Number(inserted.lastInsertRowid);
const { runPublishConversionMigration } = await import(repo + '/src/db/migrations/publish-conversion.js');
const originalPrepare = Database.prototype.prepare;
Database.prototype.prepare = function (sql) {
  if (String(sql).includes('VACUUM INTO')) throw new Error('injected backup failure');
  return originalPrepare.call(this, sql);
};
const result = runPublishConversionMigration({});
Database.prototype.prepare = originalPrepare;
const token = db.prepare('SELECT access_token FROM resources WHERE id = ?').get(resourceId).access_token;
const markerCount = db.prepare('SELECT COUNT(*) AS n FROM settings WHERE key = ?').get(marker).n;
const autoCount = db.prepare("SELECT COUNT(*) AS n FROM aggregates WHERE name LIKE '% · 单资源'").get().n;
const backups = fs.readdirSync(dataDir).filter((name) => name.startsWith('subdeck.db.bak-publish-'));
console.log('RESULT:' + JSON.stringify({ result, token, markerCount, autoCount, backups }));
db.close();
`;
  const child = spawnSync(
    process.execPath,
    ['--no-warnings', '--input-type=module', '-e', script],
    {
      cwd: repo,
      encoding: 'utf8',
      timeout: 60_000,
      env: { ...process.env, DATA_DIR: runDir, SUB_DECK_MCP_SCHEDULER: '0' },
    },
  );
  const line = String(child.stdout || '')
    .split('\n')
    .find((item) => item.startsWith('RESULT:'));
  assert.ok(line, `子进程未输出结果：${child.stderr || child.stdout}`);
  return JSON.parse(line.slice('RESULT:'.length));
}

test('备份失败（VACUUM INTO 注入）：中止且零写入，marker 不写', () => {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-publish-backup-fail-'));
  try {
    const payload = runBackupFailureChild(runDir);
    assert.equal(payload.result.failed, true);
    assert.equal(payload.result.aborted, true);
    assert.equal(payload.token, 'backup-fail-token', '备份失败不得清 token');
    assert.equal(payload.markerCount, 0, '备份失败不得写 marker');
    assert.equal(payload.autoCount, 0, '备份失败不得建聚合');
    assert.deepEqual(payload.backups, [], '失败备份必须清理，不留下不可用副本');
  } finally {
    fs.rmSync(runDir, { recursive: true, force: true });
  }
});

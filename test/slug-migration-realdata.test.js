import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import {
  REALTEST_DIR_ENV,
  REALTEST_PRELOAD_FILE,
  assertExpectedMaster,
  assertSnapshotUnchanged,
  realtestDirFromEnv,
  readOnlyRows,
  snapshotMaster,
} from './helpers/realtest-instance.js';
import { isReservedSlug, isValidSlug } from '../src/shared/slug.js';
import { fileSha256, listFiles, rowCounts, schemaHash } from './helpers/migration-fixture.js';

/*
 * P6 真库只读副本迁移验证（T1-T10）。
 * master 只读；所有写操作只发生在 mkdtemp 副本；报告/Token 文件只留在副本目录，
 * 用例结束后与副本一起删除。真实 slug/token/key 不进入断言消息或测试输出。
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLUG_SCRIPT = path.join(root, 'scripts', 'migrate-slugs.js');
const masterDir = realtestDirFromEnv();
const skip = masterDir ? false : `${REALTEST_DIR_ENV} 未设置（真库套件条件跳过）`;

function cleanEnv() {
  const env = { ...process.env };
  delete env.SUBDECK_MIGRATION_TEST;
  delete env.SUBDECK_MIGRATION_DEBUG;
  delete env.SUBDECK_MIGRATION_CONFIRM_PRODUCTION;
  return env;
}

function run(script, args, env = {}) {
  return spawnSync(process.execPath, ['--no-warnings', script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...cleanEnv(), ...env },
  });
}

function preloadEnv(tempDir) {
  return {
    NODE_OPTIONS: `--import ${pathToFileURL(REALTEST_PRELOAD_FILE).href}`,
    SUBDECK_REALTEST_NET_LOG: path.join(tempDir, 'net.log'),
  };
}

function copyMaster(master, parent) {
  const dir = fs.mkdtempSync(path.join(parent, 'subdeck-real-migration-'));
  fs.chmodSync(dir, 0o700);
  const dbPath = path.join(dir, 'subdeck.db');
  fs.copyFileSync(path.join(master, 'subdeck.db'), dbPath, fs.constants.COPYFILE_EXCL);
  fs.copyFileSync(
    path.join(master, 'secret.key'),
    path.join(dir, 'secret.key'),
    fs.constants.COPYFILE_EXCL,
  );
  fs.chmodSync(dbPath, 0o600);
  fs.chmodSync(path.join(dir, 'secret.key'), 0o600);
  return { dir, dbPath };
}

function snapshots(dbPath) {
  return {
    counts: rowCounts(dbPath),
    schema: schemaHash(dbPath),
    content: contentDigest(dbPath),
    tokens: tokenDigest(dbPath),
    logs: logsDigest(dbPath),
  };
}

function contentDigest(dbPath) {
  const db = new Database(dbPath, { readOnly: true });
  try {
    const payload = {
      resources: db.prepare('SELECT id, slug FROM resources ORDER BY id').all(),
      aggregates: db.prepare('SELECT id, slug FROM aggregates ORDER BY id').all(),
      mcp_servers: db.prepare('SELECT id, slug FROM mcp_servers ORDER BY id').all(),
      mcp_aggregations: db.prepare('SELECT id, slug FROM mcp_aggregations ORDER BY id').all(),
      mcp_members: db
        .prepare('SELECT id, aggregation_id, slug FROM mcp_aggregation_servers ORDER BY id')
        .all(),
      family: db.prepare('SELECT key, value FROM settings ORDER BY key').all(),
    };
    return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  } finally {
    db.close();
  }
}

function tokenDigest(dbPath) {
  const db = new Database(dbPath, { readOnly: true });
  try {
    const rows = db.prepare('SELECT id, access_token FROM aggregates ORDER BY id').all();
    return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  } finally {
    db.close();
  }
}

function logsDigest(dbPath) {
  const db = new Database(dbPath, { readOnly: true });
  try {
    const hash = crypto.createHash('sha256');
    for (const table of ['access_logs', 'audit_logs']) {
      const exists = db
        .prepare("SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table);
      if (!exists) continue;
      hash.update(table);
      for (const row of db.prepare(`SELECT * FROM ${table} ORDER BY id`).iterate()) {
        hash.update(JSON.stringify(row));
      }
    }
    return hash.digest('hex');
  } finally {
    db.close();
  }
}

function masterSlugDigest(master) {
  const dbPath = path.join(master, 'subdeck.db');
  const payload = {
    resources: readOnlyRows(dbPath, 'SELECT id, slug FROM resources ORDER BY id'),
    aggregates: readOnlyRows(dbPath, 'SELECT id, slug FROM aggregates ORDER BY id'),
    mcp_servers: readOnlyRows(dbPath, 'SELECT id, slug FROM mcp_servers ORDER BY id'),
    mcp_aggregations: readOnlyRows(dbPath, 'SELECT id, slug FROM mcp_aggregations ORDER BY id'),
    mcp_members: readOnlyRows(
      dbPath,
      'SELECT id, aggregation_id, slug FROM mcp_aggregation_servers ORDER BY id',
    ),
    family: readOnlyRows(
      dbPath,
      "SELECT key, value FROM settings WHERE key = 'family_status_page_slug' ORDER BY key",
    ),
  };
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function backupDirs(dir) {
  const backups = path.join(dir, 'backups');
  return fs.existsSync(backups)
    ? fs.readdirSync(backups).filter((name) => name.startsWith('pre-'))
    : [];
}

function modeOf(filePath) {
  return (fs.statSync(filePath).mode & 0o777).toString(8).padStart(3, '0');
}

function netAttempts(dir) {
  const log = path.join(dir, 'net.log');
  return fs.existsSync(log) ? fs.statSync(log).size : 0;
}

function assertMigratedSlugs(dbPath) {
  const db = new Database(dbPath, { readOnly: true });
  try {
    const tables = [
      ['resources', 'id, slug'],
      ['aggregates', 'id, slug'],
      ['mcp_servers', 'id, slug'],
      ['mcp_aggregations', 'id, slug'],
    ];
    for (const [table, columns] of tables) {
      const seen = new Set();
      for (const row of db.prepare(`SELECT ${columns} FROM ${table}`).all()) {
        assert.equal(
          isValidSlug(row.slug) && !isReservedSlug(row.slug) && !seen.has(row.slug),
          true,
          `${table} 存在空值/非法/保留字/重复 slug（id=${row.id}）`,
        );
        seen.add(row.slug);
      }
    }
    const combined = db
      .prepare('SELECT slug FROM resources UNION ALL SELECT slug FROM aggregates')
      .all();
    assert.equal(
      combined.length === new Set(combined.map((row) => row.slug)).size,
      true,
      '资源与聚合存在跨表重复 slug',
    );
    const memberGroups = new Map();
    for (const row of db
      .prepare('SELECT id, aggregation_id, slug FROM mcp_aggregation_servers')
      .all()) {
      const key = Number(row.aggregation_id);
      if (!memberGroups.has(key)) memberGroups.set(key, new Set());
      assert.equal(
        memberGroups.get(key).has(row.slug),
        false,
        `MCP 成员聚合内重复 slug（id=${row.id}）`,
      );
      memberGroups.get(key).add(row.slug);
    }
    const family = db
      .prepare("SELECT value FROM settings WHERE key = 'family_status_page_slug'")
      .get();
    if (family?.value) {
      assert.equal(
        isValidSlug(family.value) && !isReservedSlug(family.value),
        true,
        '家庭状态页 slug 非法或为保留字',
      );
    }
  } finally {
    db.close();
  }
}

function outputFieldValues(result) {
  const values = [];
  const collect = (node) => {
    if (typeof node === 'string') values.push(node);
    else if (Array.isArray(node)) node.forEach(collect);
    else if (node && typeof node === 'object') Object.values(node).forEach(collect);
  };
  const stdout = result.stdout.trim();
  if (stdout) {
    try {
      collect(JSON.parse(stdout));
    } catch {
      for (const match of stdout.matchAll(/(?:^|\s)[A-Za-z_]+=([^\s]+)/g)) {
        values.push(match[1]);
      }
    }
  }
  const stderr = result.stderr.trim();
  if (stderr) values.push(stderr);
  return values.filter(
    (value) => !value.startsWith('/') && !/^[0-9a-f]{64}$/.test(value) && value.length > 1,
  );
}

function dryRunPhase(copy, env, masterSha) {
  const dry = run(SLUG_SCRIPT, ['--db', copy.dbPath, '--db-kind', 'copy', '--json'], env);
  assert.equal(dry.status, 0, dry.stderr);
  const dryOutput = JSON.parse(dry.stdout);
  assert.equal(dryOutput.summary.objects, 29);
  assert.equal(dryOutput.summary.update, 22);
  assert.equal(dryOutput.summary.keep, 7);
  assert.equal(dryOutput.summary.resources, 20);
  assert.equal(dryOutput.summary.aggregates, 8);
  assert.equal(dryOutput.summary.mcp_servers + dryOutput.summary.mcp_aggregations, 0);
  assert.equal(dryOutput.summary.mcp_members, 0);
  assert.equal(dryOutput.summary.family, 1);
  assert.equal(dryOutput.summary.token_created, 0);
  assert.equal(dryOutput.summary.token_skipped, 2);
  assert.equal(dryOutput.summary.warnings, 0);
  assert.equal(fileSha256(copy.dbPath), masterSha);
  assert.equal(netAttempts(copy.dir), 0);
  assert.deepEqual(backupDirs(copy.dir), []);
  assert.deepEqual(listFiles(copy.dir, /^slug-migration-.*\.json$/), []);
  assert.deepEqual(listFiles(copy.dir, /^access-tokens-.*\.json$/), []);

  const reportRun = run(SLUG_SCRIPT, ['--report', '--db', copy.dbPath, '--db-kind', 'copy'], env);
  assert.equal(reportRun.status, 0, reportRun.stderr);
  const reportFiles = listFiles(copy.dir, /^slug-migration-.*\.json$/);
  assert.equal(reportFiles.length, 1);
  assert.equal(modeOf(reportFiles[0]), '600');
  const report = JSON.parse(fs.readFileSync(reportFiles[0], 'utf8'));
  assert.equal(report.entries.length, 29);
  assert.equal(report.summary.objects, 29);
  assert.equal(report.summary.token_created, 0);
  assert.equal(fileSha256(copy.dbPath), masterSha);
  assert.equal(netAttempts(copy.dir), 0);
  return { dry, reportRun, report, reportFiles };
}

function assertTokenInventoryClean(copy) {
  const inventories = listFiles(copy.dir, /^access-tokens-.*\.json$/);
  assert.equal(inventories.length, 1);
  assert.equal(modeOf(inventories[0]), '600');
  assert.equal(modeOf(path.dirname(inventories[0])), '700');
  const inventory = JSON.parse(fs.readFileSync(inventories[0], 'utf8'));
  assert.equal(inventory.summary.created, 0);
  assert.equal(inventory.database.kind, 'copy');
  for (const entry of inventory.entries) {
    assert.equal(Object.hasOwn(entry, 'token'), false);
    assert.equal(entry.action, 'skipped_existing');
  }
}

function applyPhase(copy, env, initial, reportFiles) {
  const apply = run(SLUG_SCRIPT, ['--apply', '--db', copy.dbPath, '--db-kind', 'copy'], env);
  assert.equal(apply.status, 0, apply.stderr);
  assert.equal(netAttempts(copy.dir), 0);
  assert.equal(backupDirs(copy.dir).length, 1);
  const backupDir = path.join(copy.dir, 'backups', backupDirs(copy.dir)[0]);
  assert.equal(modeOf(backupDir), '700');
  assert.equal(modeOf(path.join(backupDir, 'subdeck.db')), '600');
  assert.equal(modeOf(path.join(backupDir, 'SHA256SUMS')), '600');
  const manifest = JSON.parse(fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.integrity.integrity, 'ok');
  assert.equal(manifest.integrity.foreign_keys, 'ok');
  assert.equal(manifest.secret_key.present, true);

  const afterApply = snapshots(copy.dbPath);
  assert.deepEqual(afterApply.counts, initial.counts);
  assert.equal(afterApply.schema, initial.schema);
  assert.equal(afterApply.logs, initial.logs);
  assert.equal(afterApply.tokens, initial.tokens);
  assertMigratedSlugs(copy.dbPath);
  assertTokenInventoryClean(copy);

  const reportFilesAfterApply = listFiles(copy.dir, /^slug-migration-.*\.json$/);
  const applyReportFiles = reportFilesAfterApply.filter((file) => file !== reportFiles[0]);
  assert.equal(applyReportFiles.length, 1);
  assert.equal(modeOf(applyReportFiles[0]), '600');
  assert.deepEqual(listFiles(copy.dir, /\.tmp-/), []);
  const applyReport = JSON.parse(fs.readFileSync(applyReportFiles[0], 'utf8'));
  assert.equal(applyReport.entries.length, 29);
  assert.equal(applyReport.summary.update, 22);
  assert.equal(applyReport.summary.keep, 7);
  return { apply, backupDir, shaAfterApply: fileSha256(copy.dbPath) };
}

function idempotencyPhase(copy, env, shaAfterApply) {
  const secondDry = run(SLUG_SCRIPT, ['--db', copy.dbPath, '--db-kind', 'copy', '--json'], env);
  assert.equal(secondDry.status, 0, secondDry.stderr);
  const secondSummary = JSON.parse(secondDry.stdout).summary;
  assert.equal(secondSummary.objects, 29);
  assert.equal(secondSummary.update, 0);
  assert.equal(secondSummary.keep, 29);
  assert.equal(secondSummary.token_created, 0);
  const secondApply = run(SLUG_SCRIPT, ['--apply', '--db', copy.dbPath, '--db-kind', 'copy'], env);
  assert.equal(secondApply.status, 0, secondApply.stderr);
  assert.ok(secondApply.stdout.includes('noop'));
  assert.equal(fileSha256(copy.dbPath), shaAfterApply);
  assert.equal(backupDirs(copy.dir).length, 1);
  return { secondDry, secondApply };
}

// 失败注入：从 apply 前的备份复制到新的临时副本，验证回滚。
function failurePhase(tempRoot, backupDir, env, copies) {
  const failCopy = fs.mkdtempSync(path.join(tempRoot, 'subdeck-real-fail-'));
  fs.chmodSync(failCopy, 0o700);
  const failDb = path.join(failCopy, 'subdeck.db');
  fs.copyFileSync(path.join(backupDir, 'subdeck.db'), failDb, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(failDb, 0o600);
  const failSecret = path.join(failCopy, 'secret.key');
  fs.copyFileSync(path.join(backupDir, 'secret.key'), failSecret, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(failSecret, 0o600);
  copies.push({ dir: failCopy, dbPath: failDb });
  const failBefore = snapshots(failDb);
  const failRun = run(
    SLUG_SCRIPT,
    ['--apply', '--inject-failure=after-first-slug-update', '--db', failDb, '--db-kind', 'copy'],
    { ...env, SUBDECK_MIGRATION_TEST: '1' },
  );
  assert.equal(failRun.status, 1);
  assert.match(failRun.stderr, /注入失败/);
  const failAfter = snapshots(failDb);
  assert.deepEqual(failAfter.counts, failBefore.counts);
  assert.equal(failAfter.schema, failBefore.schema);
  assert.equal(failAfter.content, failBefore.content);
  assert.equal(failAfter.tokens, failBefore.tokens);
  assert.deepEqual(listFiles(failCopy, /^slug-migration-.*\.json$/), []);
  assert.deepEqual(listFiles(failCopy, /^access-tokens-.*\.json$/), []);
  return failRun;
}

// 报告里出现过的真实值不得作为输出字段值出现（结构键名如 family= 除外）。
function assertNoRealValuesInOutput(report, results) {
  const realValues = new Set();
  for (const entry of report.entries) {
    if (entry.old_slug) realValues.add(entry.old_slug);
    if (entry.new_slug) realValues.add(entry.new_slug);
  }
  for (const result of results) {
    for (const outputValue of outputFieldValues(result)) {
      for (const value of realValues) {
        assert.equal(outputValue.includes(value), false, '迁移输出字段值不得包含真实 slug');
      }
    }
  }
}

test('真库副本：dry-run/report/apply/失败回滚/幂等，master 只读', { skip }, async () => {
  assert.ok(masterDir, '真库 master 未设置');
  const masterBefore = snapshotMaster(masterDir);
  assertExpectedMaster(masterBefore);
  const masterSlugsBefore = masterSlugDigest(masterDir);
  const sidecarsBefore = {
    wal: fs.existsSync(path.join(masterDir, 'subdeck.db-wal')),
    shm: fs.existsSync(path.join(masterDir, 'subdeck.db-shm')),
  };
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-real-migration-parent-'));
  fs.chmodSync(tempRoot, 0o700);
  const copies = [];
  let bodyError = null;
  try {
    const copy = copyMaster(masterDir, tempRoot);
    copies.push(copy);
    assert.equal(fileSha256(copy.dbPath), masterBefore.dbSha256);
    const env = preloadEnv(copy.dir);
    const initial = snapshots(copy.dbPath);

    const dryPhase = dryRunPhase(copy, env, masterBefore.dbSha256);
    const applyPhaseResult = applyPhase(copy, env, initial, dryPhase.reportFiles);
    const idempotent = idempotencyPhase(copy, env, applyPhaseResult.shaAfterApply);
    const failRun = failurePhase(tempRoot, applyPhaseResult.backupDir, env, copies);
    assertNoRealValuesInOutput(dryPhase.report, [
      dryPhase.dry,
      dryPhase.reportRun,
      applyPhaseResult.apply,
      idempotent.secondDry,
      idempotent.secondApply,
      failRun,
    ]);
    assert.equal(netAttempts(copy.dir), 0);
  } catch (err) {
    bodyError = err;
  }
  let cleanupError = null;
  try {
    const masterAfter = snapshotMaster(masterDir);
    assertSnapshotUnchanged(masterBefore, masterAfter, '真库 master（迁移验证结束）');
    assert.equal(masterSlugDigest(masterDir), masterSlugsBefore, 'master 六个 slug 字段发生变化');
    assert.equal(
      fs.existsSync(path.join(masterDir, 'subdeck.db-wal')),
      sidecarsBefore.wal,
      'master 不应生成 WAL',
    );
    assert.equal(
      fs.existsSync(path.join(masterDir, 'subdeck.db-shm')),
      sidecarsBefore.shm,
      'master 不应生成 SHM',
    );
  } catch (err) {
    cleanupError = err;
  } finally {
    for (const copy of copies) fs.rmSync(copy.dir, { recursive: true, force: true });
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
  if (bodyError) throw bodyError;
  if (cleanupError) throw cleanupError;
});

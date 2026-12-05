import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  LEGACY,
  cleanupFixture,
  createRerandomFixture,
  fileSha256,
  listFiles,
  modeOf,
  openRerandomFixture,
  readRerandomState,
  rowCounts,
  schemaHash,
} from './helpers/rerandom-fixture.js';
import { checkpointWal, walDigest } from '../scripts/lib/migration-util.js';
import { emitRerandomSummary } from '../scripts/lib/rerandom-cli.js';
import { renderRerandomMarkdown } from '../scripts/lib/rerandom-report.js';
import { enrichEntries } from '../scripts/lib/slug-report.js';
import { finalizeReportFiles } from '../scripts/lib/slug-report-files.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = path.join(root, 'scripts', 'migrate-slug-rerandom.js');
const OLD_SCRIPT = path.join(root, 'scripts', 'migrate-slugs.js');
const fixtures = [];

function fixture(options) {
  const created = createRerandomFixture(options);
  fixtures.push(created);
  return created;
}

function cleanEnv() {
  const env = { ...process.env };
  for (const name of [
    'SUBDECK_MIGRATION_TEST',
    'SUBDECK_MIGRATION_DEBUG',
    'SUBDECK_MIGRATION_CONFIRM_PRODUCTION',
    'SUBDECK_REALTEST_DIR',
    'SUBDECK_REALTEST_MASTER_ROOT',
    'DATA_DIR',
  ]) {
    delete env[name];
  }
  return env;
}

function run(args, { env = {}, script = SCRIPT } = {}) {
  return spawnSync(process.execPath, ['--no-warnings', script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...cleanEnv(), ...env },
  });
}

function applyArgs(dbPath, extra = []) {
  return ['--apply', '--db', dbPath, '--db-kind', 'copy', ...extra];
}

function reports(dir) {
  return listFiles(dir, /^slug-rerandom-.*\.json$/);
}

function backupDirs(dir) {
  const backups = path.join(dir, 'backups');
  return fs.existsSync(backups) ? fs.readdirSync(backups) : [];
}

function makePlan(dbPath) {
  const result = run(['--report', '--db', dbPath, '--json']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  return { output, report: JSON.parse(fs.readFileSync(output.report_path, 'utf8')) };
}

function applyPlan(dbPath, planPath, extra = []) {
  return run(applyArgs(dbPath, ['--plan', planPath, '--json', ...extra]));
}

function writePlan(dir, report, mutate) {
  const copy = JSON.parse(JSON.stringify(report));
  mutate(copy);
  copy.summary.objects = copy.entries.length;
  const file = path.join(dir, `tampered-${Date.now()}-${Math.random().toString(16).slice(2)}.json`);
  fs.writeFileSync(file, `${JSON.stringify(copy, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

function planEntryMap(report) {
  return new Map(
    report.entries.map((entry) => [
      `${entry.table}:${entry.id}:${entry.aggregation_id || ''}:${entry.key || ''}`,
      entry,
    ]),
  );
}

function hasMarker(dbPath) {
  return readRerandomState(dbPath).settings.some((row) => row.key === 'slug_rerandom_marker');
}

test.after(() => {
  for (const item of fixtures) cleanupFixture(item);
});

test('冻结计划：report 的旧→新值原样 apply，不重新随机', () => {
  const { dir, dbPath } = fixture();
  const { output, report } = makePlan(dbPath);
  const applied = applyPlan(dbPath, output.report_path);
  assert.equal(applied.status, 0, applied.stderr);
  const body = JSON.parse(applied.stdout);
  assert.equal(body.plan_source, 'reviewed_report');

  const appliedReport = JSON.parse(fs.readFileSync(body.report_path, 'utf8'));
  assert.equal(appliedReport.plan.source, 'reviewed_report');
  assert.equal(appliedReport.plan.reviewed, true);
  const planned = planEntryMap(report);
  assert.equal(appliedReport.entries.length, report.entries.length);
  for (const entry of appliedReport.entries) {
    const before = planned.get(
      `${entry.table}:${entry.id}:${entry.aggregation_id || ''}:${entry.key || ''}`,
    );
    assert.ok(before, `apply 出现计划外条目 ${entry.table}`);
    assert.equal(entry.old_slug, before.old_slug);
    assert.equal(entry.new_slug, before.new_slug);
    assert.equal(entry.old_path, before.old_path);
    assert.equal(entry.new_path, before.new_path);
  }
  assert.equal(
    JSON.parse(applied.stdout).warnings.some((warning) => warning.code === 'PLAN_NOT_REVIEWED'),
    false,
  );
  assert.equal(reports(dir).length >= 2, true);
});

test('冻结计划：篡改旧值/新值/重复/缺项/新旧相交都在备份前中止', () => {
  const { dir, dbPath } = fixture();
  const { report } = makePlan(dbPath);
  const sha = fileSha256(dbPath);
  const reportsBefore = reports(dir).length;
  const first = report.entries.find((entry) => entry.table === 'resources');
  const second = report.entries.find(
    (entry) => entry.table === 'resources' && entry.id !== first.id,
  );
  const mutations = [
    (copy) => {
      copy.entries[0].old_slug = `${copy.entries[0].old_slug}-x`;
    },
    (copy) => {
      const target = copy.entries.find((entry) => entry.table === 'resources');
      target.new_slug = target.old_slug;
    },
    (copy) => {
      copy.entries.push({ ...copy.entries[0] });
    },
    (copy) => {
      copy.entries.splice(0, 1);
    },
    (copy) => {
      const target = copy.entries.find((entry) => entry.id === first.id);
      target.new_slug = `${second.old_slug}`;
    },
    (copy) => {
      copy.mcp_tool_prefix_changes[0].new_prefix = 'tampered__';
    },
    (copy) => {
      copy.mcp_tool_scope_rewrites[0].old_prefix = 'tampered__';
    },
  ];
  for (const mutate of mutations) {
    const planPath = writePlan(dir, report, mutate);
    const result = applyPlan(dbPath, planPath);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /冻结计划校验失败/);
    assert.equal(fileSha256(dbPath), sha);
    assert.deepEqual(backupDirs(dir), []);
    assert.equal(reports(dir).length, reportsBefore);
    assert.equal(hasMarker(dbPath), false);
    fs.unlinkSync(planPath);
  }
});

test('冻结计划：新集合与旧集合相交时中止（不依赖前缀错误）', () => {
  const { dir, dbPath } = fixture();
  const db = new Database(dbPath);
  db.prepare('UPDATE resources SET slug = ? WHERE slug = ?').run(
    'rules-aaaaaaaa',
    LEGACY.resRulesProxy,
  );
  db.close();
  const { report } = makePlan(dbPath);
  const shared = report.entries.filter((entry) => entry.namespace === 'resource_aggregate');
  const oldSlug = shared.find((entry) => entry.old_slug === 'rules-aaaaaaaa');
  assert.ok(oldSlug);
  const target = shared.find(
    (entry) => entry.id !== oldSlug.id && /^rules-[a-z0-9]{8}$/.test(entry.new_slug),
  );
  const planPath = writePlan(dir, report, (copy) => {
    const item = copy.entries.find(
      (entry) => entry.table === target.table && entry.id === target.id,
    );
    item.new_slug = 'rules-aaaaaaaa';
    item.new_path = item.new_path.replace(target.new_slug, 'rules-aaaaaaaa');
  });
  const sha = fileSha256(dbPath);
  const result = applyPlan(dbPath, planPath);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /新值与旧值相交/);
  assert.equal(fileSha256(dbPath), sha);
  assert.deepEqual(backupDirs(dir), []);
});

test('缺少 secret.key：默认在备份前中止；显式允许才继续并显著告警', () => {
  const { dir, dbPath } = fixture({ secretKey: false });
  const { output } = makePlan(dbPath);
  const sha = fileSha256(dbPath);
  const denied = applyPlan(dbPath, output.report_path);
  assert.notEqual(denied.status, 0);
  assert.match(denied.stderr, /secret\.key/);
  assert.equal(fileSha256(dbPath), sha);
  assert.equal(fs.existsSync(path.join(dir, 'backups')), false);

  const allowed = applyPlan(dbPath, output.report_path, ['--allow-missing-secret-key']);
  assert.equal(allowed.status, 0, allowed.stderr);
  const body = JSON.parse(allowed.stdout);
  assert.equal(
    body.warnings.some((warning) => warning.code === 'SECRET_KEY_MISSING'),
    true,
  );
  assert.match(allowed.stderr, /SECRET_KEY_MISSING/);
  const manifest = JSON.parse(
    fs.readFileSync(path.join(body.backup_path, 'manifest.json'), 'utf8'),
  );
  assert.equal(manifest.secret_key.present, false);
  assert.equal(manifest.secret_key.missing, true);
  const appliedReport = JSON.parse(fs.readFileSync(body.report_path, 'utf8'));
  assert.equal(
    appliedReport.warnings.some((warning) => warning.code === 'SECRET_KEY_MISSING'),
    true,
  );
});

test('WAL：干净库先 checkpoint 停写，apply 前检查安静并在提交后 checkpoint 再算最终哈希', () => {
  const { dir, dbPath } = fixture({ journalMode: 'WAL' });
  const before = fileSha256(dbPath);
  const { output } = makePlan(dbPath);
  // 报告使用只读连接，退出后会留下 0 字节 WAL 与 -shm 读标记；
  // 生产 runbook 要求停服务后先 checkpoint 清理侧车，再执行 --require-quiet apply。
  checkpointWal(dbPath, { label: '报告后停写' });
  assert.equal(fs.existsSync(`${dbPath}-shm`), false);
  const applied = applyPlan(dbPath, output.report_path, ['--require-quiet']);
  assert.equal(applied.status, 0, applied.stderr);
  const body = JSON.parse(applied.stdout);
  assert.equal(fileSha256(dbPath), body.database.sha256_after);
  const walPath = `${dbPath}-wal`;
  assert.equal(!fs.existsSync(walPath) || fs.statSync(walPath).size === 0, true);
  assert.notEqual(before, body.database.sha256_after);
  assert.equal(reports(dir).length >= 2, true);
  assert.equal(backupDirs(dir).length, 1);
});

test('WAL：--require-quiet 遇到活动写连接/非空侧车时在备份前中止', () => {
  const { dir, dbPath } = fixture({ journalMode: 'WAL' });
  const { output } = makePlan(dbPath);
  const sha = fileSha256(dbPath);
  const writer = new Database(dbPath);
  try {
    writer.exec('PRAGMA busy_timeout = 5000');
    writer.exec('BEGIN IMMEDIATE');
    writer
      .prepare("UPDATE settings SET value = '0' WHERE key = 'family_status_page_enabled'")
      .run();
    const result = applyPlan(dbPath, output.report_path, ['--require-quiet']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /DB_NOT_QUIET|停写|非空|活动写连接/);
    assert.equal(fileSha256(dbPath), sha);
    assert.deepEqual(backupDirs(dir), []);
  } finally {
    try {
      writer.exec('ROLLBACK');
    } catch {
      /* 事务可能已结束 */
    }
    writer.close();
  }
});

test('WAL：非空 -shm 即使无 WAL 也视为未停写并在备份前中止', () => {
  const { dir, dbPath } = fixture();
  const { output } = makePlan(dbPath);
  const sha = fileSha256(dbPath);
  fs.writeFileSync(`${dbPath}-shm`, 'synthetic-shm');
  try {
    const result = applyPlan(dbPath, output.report_path, ['--require-quiet']);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /非空 -shm|DB_NOT_QUIET/);
    assert.equal(fileSha256(dbPath), sha);
    assert.deepEqual(backupDirs(dir), []);
  } finally {
    fs.rmSync(`${dbPath}-shm`, { force: true });
  }
});

test('WAL：持有读者导致 checkpoint 失败时保留临时报告，释放后 recover 成功', () => {
  const { dir, dbPath } = fixture({ journalMode: 'WAL' });
  const { output } = makePlan(dbPath);
  const reader = new Database(dbPath);
  try {
    reader.exec('BEGIN');
    reader.prepare('SELECT COUNT(*) AS count FROM resources').get();
    const result = applyPlan(dbPath, output.report_path);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /提交已完成但 WAL checkpoint 失败/);
    assert.match(result.stderr, /--recover/);
    assert.equal(hasMarker(dbPath), true);
    assert.equal(listFiles(dir, /^\.slug-rerandom-.*\.tmp-/).length, 2);
  } finally {
    try {
      reader.exec('COMMIT');
    } catch {
      /* 事务可能已结束 */
    }
    reader.close();
  }
  const recovered = run(['--recover', '--db', dbPath, '--db-kind', 'copy', '--json']);
  assert.equal(recovered.status, 0, recovered.stderr);
  const body = JSON.parse(recovered.stdout);
  assert.equal(fileSha256(dbPath), body.database.sha256_after);
  assert.equal(listFiles(dir, /^\.slug-rerandom-.*\.tmp-/).length, 0);
  const walPath = `${dbPath}-wal`;
  assert.equal(!fs.existsSync(walPath) || fs.statSync(walPath).size === 0, true);
});

test('WAL：dry-run/report 只读不改主库与 WAL 哈希', () => {
  const { dbPath } = fixture({ journalMode: 'WAL' });
  const sha = fileSha256(dbPath);
  const wal = walDigest(dbPath);
  const dry = run(['--dry-run', '--db', dbPath, '--json']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.equal(fileSha256(dbPath), sha);
  assert.equal(walDigest(dbPath), wal);
  const report = run(['--report', '--db', dbPath, '--json']);
  assert.equal(report.status, 0, report.stderr);
  const body = JSON.parse(report.stdout);
  assert.equal(fileSha256(dbPath), sha);
  assert.equal(walDigest(dbPath), wal);
  assert.equal(body.database.sha256_before, sha);
  assert.equal(body.database.sha256_after, sha);
  assert.equal(body.database.wal_sha256, wal);
});

test('家庭状态页：行缺失但 enabled=1 时插入 settings 行，首次 apply settings +2', () => {
  const { dir, dbPath } = fixture({ family: 'missing-enabled' });
  const before = rowCounts(dbPath);
  const { output, report } = makePlan(dbPath);
  const family = report.entries.find((entry) => entry.table === 'settings');
  assert.ok(family);
  assert.equal(family.insert, true);
  assert.equal(family.old_slug, '');
  assert.equal(family.old_path, null);
  const applied = applyPlan(dbPath, output.report_path);
  assert.equal(applied.status, 0, applied.stderr);
  const state = readRerandomState(dbPath);
  const slug = state.settings.find((row) => row.key === 'family_status_page_slug').value;
  assert.match(slug, /^status-[a-z0-9]{8}$/);
  const after = rowCounts(dbPath);
  assert.equal(after.settings, before.settings + 2);
  const reportAfter = JSON.parse(fs.readFileSync(JSON.parse(applied.stdout).report_path, 'utf8'));
  const familyAfter = reportAfter.entries.find((entry) => entry.table === 'settings');
  assert.equal(familyAfter.insert, true);
  assert.equal(familyAfter.new_slug, slug);
  assert.equal(familyAfter.new_path, `/status/${slug}`);
  assert.equal(reports(dir).length >= 2, true);
});

test('家庭状态页：行缺失且未启用时不做家庭条目、不插入行', () => {
  const { dbPath } = fixture({ family: 'missing-disabled' });
  const before = rowCounts(dbPath);
  const { output, report } = makePlan(dbPath);
  assert.equal(
    report.entries.some((entry) => entry.table === 'settings'),
    false,
  );
  const applied = applyPlan(dbPath, output.report_path);
  assert.equal(applied.status, 0, applied.stderr);
  const after = rowCounts(dbPath);
  assert.equal(after.settings, before.settings + 1);
  assert.equal(
    readRerandomState(dbPath).settings.some((row) => row.key === 'family_status_page_slug'),
    false,
  );
});

test('备份恢复实练：备份 DB+secret.key 恢复后旧 slug/行数/schema 一致', () => {
  const { dir, dbPath } = fixture();
  const beforeCounts = rowCounts(dbPath);
  const beforeSchema = schemaHash(dbPath);
  const { output } = makePlan(dbPath);
  const applied = applyPlan(dbPath, output.report_path);
  assert.equal(applied.status, 0, applied.stderr);
  const backup = JSON.parse(applied.stdout).backup_path;
  const restoreDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-rerandom-restore-'));
  fs.chmodSync(restoreDir, 0o700);
  try {
    for (const name of ['subdeck.db', 'secret.key']) {
      const target = path.join(restoreDir, name);
      fs.copyFileSync(path.join(backup, name), target);
      fs.chmodSync(target, 0o600);
    }
    assert.equal(
      fileSha256(path.join(restoreDir, 'secret.key')),
      fileSha256(path.join(backup, 'secret.key')),
    );
    assert.equal(schemaHash(path.join(restoreDir, 'subdeck.db')), beforeSchema);
    assert.deepEqual(rowCounts(path.join(restoreDir, 'subdeck.db')), beforeCounts);
    const db = openRerandomFixture(path.join(restoreDir, 'subdeck.db'));
    try {
      const oldSlugs = [
        ['resources', LEGACY.resRulesProxy],
        ['resources', LEGACY.resTvbox],
        ['resources', LEGACY.resRaw],
        ['aggregates', LEGACY.aggHidden],
        ['aggregates', LEGACY.aggAi],
        ['mcp_servers', LEGACY.mcpServerOne],
        ['mcp_aggregations', LEGACY.mcpAggOne],
        ['mcp_aggregation_servers', LEGACY.memberOne],
      ];
      for (const [table, slug] of oldSlugs) {
        const row = db.prepare(`SELECT COUNT(*) AS count FROM ${table} WHERE slug = ?`).get(slug);
        assert.equal(Number(row.count) >= 1, true, `${table} 备份缺少旧 slug`);
      }
      const family = db
        .prepare("SELECT value FROM settings WHERE key = 'family_status_page_slug'")
        .get();
      assert.equal(family.value, LEGACY.family);
      assert.equal(
        db
          .prepare("SELECT COUNT(*) AS count FROM settings WHERE key = 'slug_rerandom_marker'")
          .get().count,
        0,
      );
    } finally {
      db.close();
    }
    assert.equal(fs.existsSync(path.join(dir, 'backups')), true);
  } finally {
    fs.rmSync(restoreDir, { recursive: true, force: true });
  }
});

test('报告目录 0700（副本收紧）、生产目录不 chmod、finalize 失败清理、Markdown 转义', () => {
  const { dir, dbPath } = fixture();
  fs.chmodSync(dir, 0o755);
  const copyReport = run(['--report', '--db', dbPath, '--db-kind', 'copy', '--json']);
  assert.equal(copyReport.status, 0, copyReport.stderr);
  assert.equal(modeOf(dir), '700');
  const reportPath = JSON.parse(copyReport.stdout).report_path;
  assert.equal(modeOf(reportPath), '600');

  // 生产目标只检查并告警 REPORT_DIR_MODE，不修改共享数据目录权限。
  const prodDir = path.join(dir, 'prod-report');
  fs.mkdirSync(prodDir, { mode: 0o755 });
  fs.chmodSync(prodDir, 0o755);
  const prodDb = path.join(prodDir, 'subdeck.db');
  fs.copyFileSync(dbPath, prodDb);
  const prodReport = run(['--report', '--db', prodDb, '--json']);
  assert.equal(prodReport.status, 0, prodReport.stderr);
  assert.equal(modeOf(prodDir), '755');
  const prodPayload = JSON.parse(prodReport.stdout);
  assert.equal(
    prodPayload.warnings.some((warning) => warning.code === 'REPORT_DIR_MODE'),
    true,
  );

  const before = reports(dir).length;
  const failed = run(['--report', '--db', dbPath, '--json'], {
    env: { SUBDECK_MIGRATION_TEST: '1' },
  });
  assert.equal(failed.status, 0, failed.stderr);
  const injected = run(['--report', '--db', dbPath, '--inject-failure=report-finalize', '--json'], {
    env: { SUBDECK_MIGRATION_TEST: '1' },
  });
  assert.notEqual(injected.status, 0);
  assert.match(injected.stderr, /report-finalize/);
  assert.equal(reports(dir).length, before + 1);
  assert.equal(listFiles(dir, /^\.slug-rerandom-.*\.tmp-/).length, 0);

  const parsed = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  parsed.entries[0].client_action = 'a|b\nc`d\\e';
  const markdown = renderRerandomMarkdown(parsed);
  assert.match(markdown, /a\\\|b<br>c\\`d\\\\e/);
  assert.equal(markdown.includes('a|b'), false);
});

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function prodApplyArgs(dbPath, planPath, extra = []) {
  return [
    '--apply',
    '--db',
    dbPath,
    '--db-kind',
    'prod',
    '--confirm-production',
    '--plan',
    planPath,
    ...extra,
  ];
}

const PROD_ENV = { SUBDECK_MIGRATION_CONFIRM_PRODUCTION: '1' };

function copyApplyArgs(dbPath, planPath, sha) {
  return [
    '--apply',
    '--db',
    dbPath,
    '--db-kind',
    'copy',
    '--plan',
    planPath,
    '--plan-sha256',
    sha,
    '--json',
  ];
}

function replaceNewSlug(dir, report, target, candidate) {
  return writePlan(dir, report, (copy) => {
    const entry = copy.entries.find((item) => item.table === target.table && item.id === target.id);
    const enriched = enrichEntries([{ ...entry, new_slug: candidate }])[0];
    entry.new_slug = candidate;
    entry.new_path = enriched.new_path;
    entry.client_action = enriched.client_action;
  });
}

test('计划完整性：合法 new_slug 被替换后，缺失/不符 sha 都在备份前中止', () => {
  const { dir, dbPath } = fixture();
  const { output, report } = makePlan(dbPath);
  const target = report.entries.find((entry) => entry.table === 'resources' && !entry.insert);
  const candidate = `${target.new_slug.replace(/-[a-z0-9]{8}$/, '')}-q7z3x9k2`;
  assert.equal(
    report.entries.some((entry) => [entry.old_slug, entry.new_slug].includes(candidate)),
    false,
  );
  const planPath = replaceNewSlug(dir, report, target, candidate);
  const tamperedSha = sha256File(planPath);
  assert.notEqual(tamperedSha, output.plan_sha256);
  const beforeSha = fileSha256(dbPath);

  const mismatch = run(copyApplyArgs(dbPath, planPath, output.plan_sha256));
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /PLAN_SHA256_MISMATCH/);
  assert.equal(fileSha256(dbPath), beforeSha);
  assert.deepEqual(backupDirs(dir), []);

  const missing = run(prodApplyArgs(dbPath, planPath, ['--json']), { env: PROD_ENV });
  assert.notEqual(missing.status, 0);
  assert.match(missing.stderr, /PLAN_SHA256_REQUIRED/);
  assert.equal(fileSha256(dbPath), beforeSha);
  assert.deepEqual(backupDirs(dir), []);

  // 替换后的文件本身合法：提供其真实 sha 就能按替换值执行，证明 sha 是审阅锚点。
  const applied = run(copyApplyArgs(dbPath, planPath, tamperedSha));
  assert.equal(applied.status, 0, applied.stderr);
  const appliedReport = JSON.parse(fs.readFileSync(JSON.parse(applied.stdout).report_path, 'utf8'));
  const appliedEntry = appliedReport.entries.find(
    (entry) => entry.table === target.table && entry.id === target.id,
  );
  assert.equal(appliedEntry.new_slug, candidate);
});

test('生产 apply：--plan 权限宽于 0600 拒绝，副本模式仅告警并继续', () => {
  const { dir, dbPath } = fixture();
  const { output } = makePlan(dbPath);
  const wide = path.join(dir, 'plan-wide.json');
  fs.copyFileSync(output.report_path, wide);
  fs.chmodSync(wide, 0o644);
  const wideSha = sha256File(wide);

  const prod = run(prodApplyArgs(dbPath, wide, ['--plan-sha256', wideSha, '--json']), {
    env: PROD_ENV,
  });
  assert.notEqual(prod.status, 0);
  assert.match(prod.stderr, /PLAN_FILE_MODE/);
  assert.deepEqual(backupDirs(dir), []);

  const copy = run([
    '--apply',
    '--db',
    dbPath,
    '--db-kind',
    'copy',
    '--plan',
    wide,
    '--plan-sha256',
    wideSha,
    '--json',
  ]);
  assert.equal(copy.status, 0, copy.stderr);
  assert.match(copy.stderr, /PLAN_FILE_MODE/);
});

test('冻结计划：超过 32 MiB 直接拒绝且不备份', () => {
  const { dir, dbPath } = fixture();
  const { output } = makePlan(dbPath);
  const huge = path.join(dir, 'plan-huge.json');
  fs.copyFileSync(output.report_path, huge);
  fs.truncateSync(huge, 32 * 1024 * 1024 + 1);
  const result = applyPlan(dbPath, huge);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /PLAN_FILE_TOO_LARGE/);
  assert.deepEqual(backupDirs(dir), []);
});

test('report：输出 plan_sha256，残留侧车以 REPORT_SIDECAR_PRESENT 提示且不删除', () => {
  const { dbPath } = fixture();
  const shm = `${dbPath}-shm`;
  fs.writeFileSync(shm, '');
  const result = run(['--report', '--db', dbPath, '--db-kind', 'copy', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.match(body.plan_sha256, /^[a-f0-9]{64}$/);
  assert.equal(body.plan_sha256, sha256File(body.report_path));
  assert.equal(
    body.warnings.some((warning) => warning.code === 'REPORT_SIDECAR_PRESENT'),
    true,
  );
  assert.match(result.stderr, /REPORT_SIDECAR_PRESENT/);
  assert.equal(fs.existsSync(shm), true, '--report 必须保持只读，不删除残留侧车');
});

test('计划 JSON 语法错误：错误信息不回显文件中的 slug', () => {
  const { dir, dbPath } = fixture();
  const planPath = path.join(dir, 'broken-plan.json');
  const sentinel = 'leak-sentinel-abc123';
  fs.writeFileSync(
    planPath,
    `{"schema":"subdeck.slug-rerandom","entries":[{"old_slug":"${sentinel}"`,
    { mode: 0o600 },
  );
  fs.chmodSync(planPath, 0o600);
  const result = applyPlan(dbPath, planPath);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /JSON 语法错误/);
  assert.match(result.stderr, /position=|line=/);
  assert.equal(result.stderr.includes(sentinel), false);
  assert.equal(result.stderr.includes(planPath), true);
});

test('冻结计划：mapping 元数据重复+缺项、半对前缀都拒绝', () => {
  const { dir, dbPath } = fixture();
  const { report } = makePlan(dbPath);
  const prefix = report.mcp_tool_prefix_changes;
  const rewrites = report.mcp_tool_scope_rewrites;
  assert.equal(prefix.length >= 3, true);
  assert.equal(rewrites.length >= 3, true);
  const cases = [
    {
      name: 'prefix 重复+缺项',
      pattern: /mcp_tool_prefix_changes/,
      mutate: (copy) => {
        copy.mcp_tool_prefix_changes = [prefix[0], prefix[0], prefix[1]];
      },
    },
    {
      name: 'scope 重复+缺项',
      pattern: /mcp_tool_scope_rewrites/,
      mutate: (copy) => {
        copy.mcp_tool_scope_rewrites = [rewrites[0], rewrites[0], rewrites[1]];
      },
    },
    {
      name: 'prefix 半对',
      pattern: /成对/,
      mutate: (copy) => {
        copy.mcp_tool_prefix_changes[0].new_prefix = '';
      },
    },
    {
      name: 'scope 半对',
      pattern: /成对/,
      mutate: (copy) => {
        copy.mcp_tool_scope_rewrites[0].old_prefix = '';
      },
    },
  ];
  const sha = fileSha256(dbPath);
  for (const item of cases) {
    const planPath = writePlan(dir, report, item.mutate);
    const result = applyPlan(dbPath, planPath);
    assert.notEqual(result.status, 0, item.name);
    assert.match(result.stderr, item.pattern, item.name);
    assert.equal(fileSha256(dbPath), sha);
    assert.deepEqual(backupDirs(dir), []);
    fs.unlinkSync(planPath);
  }
});

const REALTEST_MASTER_ROOT = ['', 'var', 'lib', 'subdeck-realtest'].join('/');

test(
  '--report 拒绝真库母本目录且零写入（只读检查）',
  { skip: !fs.existsSync(path.join(REALTEST_MASTER_ROOT, 'p0-2026-11-09/subdeck.db')) },
  () => {
    const masterRoot = REALTEST_MASTER_ROOT;
    const masterDb = path.join(masterRoot, 'p0-2026-11-09/subdeck.db');
    const before = fs.readdirSync(masterRoot).sort();
    const modeBefore = modeOf(masterRoot);
    const result = run(['--report', '--db', masterDb, '--db-kind', 'copy', '--json'], {
      env: { SUBDECK_REALTEST_MASTER_ROOT: masterRoot },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /REALTEST_TARGET_FORBIDDEN/);
    assert.deepEqual(fs.readdirSync(masterRoot).sort(), before);
    assert.equal(modeOf(masterRoot), modeBefore);
  },
);

test('--report 拒绝 SUBDECK_REALTEST_DIR 母本目录且不改权限/不写文件', () => {
  const { dir, dbPath } = fixture();
  fs.chmodSync(dir, 0o755);
  const before = listFiles(dir, /.*/).length;
  const result = run(['--report', '--db', dbPath, '--json'], {
    env: { SUBDECK_REALTEST_DIR: dir },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /REALTEST_TARGET_FORBIDDEN/);
  assert.equal(listFiles(dir, /.*/).length, before);
  assert.equal(modeOf(dir), '755');
});

test('emitRerandomSummary：extra 不能覆盖 marker 与 apply_allowed', () => {
  const logs = [];
  const original = console.log;
  console.log = (...args) => logs.push(args.join(' '));
  try {
    emitRerandomSummary({
      mode: 'dry-run',
      dbPath: '/tmp/example.db',
      database: { kind: 'copy' },
      summary: {
        objects: 0,
        update: 0,
        keep: 0,
        resources: 0,
        aggregates: 0,
        mcp_servers: 0,
        mcp_aggregations: 0,
        mcp_members: 0,
        family: 0,
        warnings: 0,
      },
      marker: { present: false, valid: false },
      json: true,
      extra: { apply_allowed: true, marker_present: true },
      applyAllowed: false,
    });
  } finally {
    console.log = original;
  }
  const payload = JSON.parse(logs[0]);
  assert.equal(payload.apply_allowed, false);
  assert.equal(payload.marker_present, false);
});

test('旧入口 --recover 在 R3 marker 后拒绝', () => {
  const { dbPath } = fixture();
  const { output } = makePlan(dbPath);
  const applied = applyPlan(dbPath, output.report_path);
  assert.equal(applied.status, 0, applied.stderr);
  const recovered = run(['--recover', '--db', dbPath], { script: OLD_SCRIPT });
  assert.notEqual(recovered.status, 0);
  assert.match(recovered.stderr, /SLUG_RERANDOM_ALREADY_APPLIED/);
  assert.match(recovered.stderr, /migrate-slug-rerandom/);
});

test('N8：坏 --plan-sha256 在报告目录 chmod 前中止，目录权限不变', () => {
  const { dir, dbPath } = fixture();
  const { output } = makePlan(dbPath);
  fs.chmodSync(dir, 0o755);
  const beforeSha = fileSha256(dbPath);
  const reportsBefore = reports(dir).length;
  const result = run(copyApplyArgs(dbPath, output.report_path, '0'.repeat(64)));
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /PLAN_SHA256_MISMATCH/);
  assert.equal(modeOf(dir), '755', '坏 sha 不得在计划校验前 chmod 报告目录');
  assert.equal(fileSha256(dbPath), beforeSha);
  assert.deepEqual(backupDirs(dir), []);
  assert.equal(reports(dir).length, reportsBefore);
});

test('N10：apply/recover 拒绝 SUBDECK_REALTEST_DIR 任意深度母本且零写入', () => {
  const { dbPath } = fixture();
  const realRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-realtest-deep-'));
  const deepDir = path.join(realRoot, 'a', 'b');
  fs.mkdirSync(deepDir, { recursive: true, mode: 0o700 });
  const deepDb = path.join(deepDir, 'subdeck.db');
  fs.copyFileSync(dbPath, deepDb);
  fs.chmodSync(deepDir, 0o755);
  const beforeSha = fileSha256(deepDb);
  const env = { SUBDECK_REALTEST_DIR: realRoot };
  try {
    for (const [label, args] of [
      ['apply', ['--apply', '--db', deepDb, '--db-kind', 'copy', '--json']],
      ['recover', ['--recover', '--db', deepDb, '--db-kind', 'copy', '--json']],
    ]) {
      const result = run(args, { env });
      assert.notEqual(result.status, 0, label);
      assert.match(result.stderr, /REALTEST_TARGET_FORBIDDEN/, label);
      assert.match(result.stderr, new RegExp(`--${label}`), label);
      assert.equal(fileSha256(deepDb), beforeSha, `${label} 改写了母本 DB`);
      assert.equal(modeOf(deepDir), '755', `${label} 修改了母本目录权限`);
      assert.deepEqual(fs.readdirSync(deepDir).sort(), ['subdeck.db'], `${label} 写入了文件`);
    }
  } finally {
    fs.rmSync(realRoot, { recursive: true, force: true });
  }
});

test('N14：根外硬链接指向深层母本时 apply/recover 也拒绝且零写入', () => {
  const { dbPath } = fixture();
  const realRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-realtest-n14-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-realtest-n14-outside-'));
  const deepDir = path.join(realRoot, 'a', 'b');
  fs.mkdirSync(deepDir, { recursive: true, mode: 0o700 });
  const deepDb = path.join(deepDir, 'subdeck.db');
  fs.copyFileSync(dbPath, deepDb);
  const linkDb = path.join(outside, 'master-link.db');
  fs.linkSync(deepDb, linkDb);
  fs.chmodSync(deepDir, 0o755);
  const shaBefore = fileSha256(deepDb);
  const bytesBefore = fs.statSync(deepDb).size;
  const mtimeBefore = fs.statSync(deepDb).mtimeMs;
  const env = { SUBDECK_REALTEST_DIR: realRoot };
  try {
    for (const [label, args] of [
      ['apply', ['--apply', '--db', linkDb, '--db-kind', 'copy', '--json']],
      ['recover', ['--recover', '--db', linkDb, '--db-kind', 'copy', '--json']],
    ]) {
      const result = run(args, { env });
      assert.notEqual(result.status, 0, `${label} 允许写根外硬链接`);
      assert.match(result.stderr, /REALTEST_TARGET_FORBIDDEN/, label);
      assert.equal(fileSha256(deepDb), shaBefore, `${label} 改写了母本 DB`);
      assert.equal(fs.statSync(deepDb).size, bytesBefore, `${label} 改变了母本字节数`);
      assert.equal(fs.statSync(deepDb).mtimeMs, mtimeBefore, `${label} 改变了母本 mtime`);
      assert.equal(modeOf(deepDir), '755', `${label} 修改了母本目录权限`);
      assert.deepEqual(fs.readdirSync(deepDir).sort(), ['subdeck.db'], `${label} 写入了文件`);
      assert.deepEqual(
        fs.readdirSync(outside).sort(),
        ['master-link.db'],
        `${label} 写入了 outside`,
      );
    }
    for (const [label, args] of [
      ['apply', ['--apply', '--db', deepDb, '--db-kind', 'copy', '--json']],
      ['recover', ['--recover', '--db', deepDb, '--db-kind', 'copy', '--json']],
    ]) {
      const result = run(args, { env });
      assert.notEqual(result.status, 0, `${label} 允许写深层母本`);
      assert.match(result.stderr, /REALTEST_TARGET_FORBIDDEN/, label);
      assert.equal(fileSha256(deepDb), shaBefore, `${label} 改写了深层母本`);
      assert.equal(fs.statSync(deepDb).mtimeMs, mtimeBefore, `${label} 改变了深层母本 mtime`);
    }
  } finally {
    fs.rmSync(realRoot, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  }
});

test(
  'N11：生产 apply 要求 --plan 属主为当前用户，副本模式仅告警',
  { skip: typeof process.getuid !== 'function' || process.getuid() !== 0 },
  () => {
    const { dir, dbPath } = fixture();
    const { output } = makePlan(dbPath);
    const planPath = output.report_path;
    const sha = sha256File(planPath);
    fs.chownSync(planPath, 65534, 65534);
    try {
      const beforeSha = fileSha256(dbPath);
      const prod = run(prodApplyArgs(dbPath, planPath, ['--plan-sha256', sha, '--json']), {
        env: PROD_ENV,
      });
      assert.notEqual(prod.status, 0);
      assert.match(prod.stderr, /PLAN_FILE_OWNER/);
      assert.equal(fileSha256(dbPath), beforeSha);
      assert.deepEqual(backupDirs(dir), []);

      const copy = run(copyApplyArgs(dbPath, planPath, sha));
      assert.equal(copy.status, 0, copy.stderr);
      assert.match(copy.stderr, /PLAN_FILE_OWNER/);
    } finally {
      fs.chownSync(planPath, process.getuid(), process.getgid());
    }
  },
);

test('N12：旧入口损坏临时报告恢复时 stderr 不回显 slug', () => {
  const { dir, dbPath } = fixture();
  const sentinel = LEGACY.resRulesProxy;
  const finalName = 'slug-migration-20260101000000000.json';
  const tempName = path.join(dir, `.${finalName}.tmp-${process.pid}-deadbeef`);
  fs.writeFileSync(
    tempName,
    `{"schema":"subdeck.slug-migration","entries":[{"old_slug":"${sentinel}"`,
    { mode: 0o600 },
  );
  fs.chmodSync(tempName, 0o600);
  const result = run(['--recover', '--db', dbPath, '--db-kind', 'copy'], { script: OLD_SCRIPT });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /JSON 语法错误/);
  assert.equal(result.stderr.includes(sentinel), false, 'stderr 回显了真实 slug');
  assert.equal(fs.existsSync(tempName), true, '恢复失败不得删除临时报告');
});

test('N12：finalizeReportFiles 的 JSON 解析错误同样脱敏', () => {
  const { dir } = fixture();
  const sentinel = LEGACY.memberOne;
  const jsonPath = path.join(dir, 'slug-migration-n12.json');
  const tempJson = path.join(dir, `.slug-migration-n12.json.tmp-${process.pid}-x`);
  fs.writeFileSync(tempJson, `{"entries":[{"new_slug":"${sentinel}"`, { mode: 0o600 });
  fs.chmodSync(tempJson, 0o600);
  let caught = null;
  try {
    finalizeReportFiles(
      {
        jsonPath,
        markdownPath: jsonPath.replace(/\.json$/, '.md'),
        tempJson,
        tempMarkdown: path.join(dir, '.slug-migration-n12.md.tmp-x'),
      },
      'sha',
    );
  } catch (err) {
    caught = err;
  }
  assert.ok(caught, '损坏临时报告必须抛错');
  assert.equal(caught.code, 'JSON_PARSE_FAILED');
  assert.match(caught.message, /JSON 语法错误/);
  assert.equal(caught.message.includes(sentinel), false, '错误信息回显了真实 slug');
  assert.equal(caught.message.includes(tempJson), true);
});

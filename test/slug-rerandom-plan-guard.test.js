import assert from 'node:assert/strict';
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

test('报告目录 0700、finalize 失败清理临时与正式文件、Markdown 转义', () => {
  const { dir, dbPath } = fixture();
  fs.chmodSync(dir, 0o755);
  const report = run(['--report', '--db', dbPath, '--json']);
  assert.equal(report.status, 0, report.stderr);
  assert.equal(modeOf(dir), '700');
  const reportPath = JSON.parse(report.stdout).report_path;
  assert.equal(modeOf(reportPath), '600');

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

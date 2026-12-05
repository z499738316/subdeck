import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  EXPECTED,
  LEGACY,
  cleanupFixture,
  contentHash,
  createMigrationFixture,
  fileSha256,
  fixtureSlugs,
  fixtureTokens,
  listFiles,
  rowCounts,
  schemaHash,
} from './helpers/migration-fixture.js';
import {
  assertApplyTargetAllowed,
  assertStableRead,
  sidecarState,
} from '../scripts/lib/migration-util.js';
import { applySlugUpdates } from '../scripts/lib/slug-data.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLUG_SCRIPT = path.join(root, 'scripts', 'migrate-slugs.js');
const TOKEN_SCRIPT = path.join(root, 'scripts', 'migrate-access-tokens.js');
const fixtures = [];

function fixture(options) {
  const created = createMigrationFixture(options);
  fixtures.push(created);
  return created;
}

function cleanEnv() {
  const env = { ...process.env };
  delete env.SUBDECK_MIGRATION_TEST;
  delete env.SUBDECK_MIGRATION_DEBUG;
  delete env.SUBDECK_MIGRATION_CONFIRM_PRODUCTION;
  return env;
}

function run(script, args, { env = {} } = {}) {
  return spawnSync(process.execPath, ['--no-warnings', script, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...cleanEnv(), ...env },
  });
}

function slugReportFiles(dir) {
  return listFiles(dir, /^slug-migration-.*\.json$/);
}

function tokenInventoryFiles(dir) {
  const secrets = path.join(dir, 'secrets');
  return fs.existsSync(secrets) ? listFiles(secrets, /^access-tokens-.*\.json$/) : [];
}

function backupDirs(dir) {
  const backups = path.join(dir, 'backups');
  return fs.existsSync(backups)
    ? fs
        .readdirSync(backups)
        .filter((name) => name.startsWith('pre-'))
        .map((name) => path.join(backups, name))
        .sort()
    : [];
}

function modeOf(filePath) {
  return (fs.statSync(filePath).mode & 0o777).toString(8).padStart(3, '0');
}

function tokenRecords(dbPath) {
  return new Map(fixtureTokens(dbPath).map((row) => [Number(row.id), row.access_token]));
}

test.after(() => {
  for (const item of fixtures) cleanupFixture(item);
});

test('dry-run 只读：计数完整、DB 哈希/mtime 不变、无任何文件写入', () => {
  const { dir, dbPath } = fixture();
  const beforeSha = fileSha256(dbPath);
  const beforeStat = fs.statSync(dbPath);
  const result = run(SLUG_SCRIPT, ['--db', dbPath, '--db-kind', 'copy', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.mode, 'dry-run');
  assert.equal(output.summary.objects, 22);
  assert.equal(output.summary.update, 21);
  assert.equal(output.summary.keep, 1);
  assert.equal(output.summary.fallback_prefix_id, 5);
  assert.equal(output.summary.conflict_suffix, 2);
  assert.equal(output.summary.token_created, 1);
  assert.equal(output.summary.token_skipped, 2);
  assert.equal(output.summary.warnings, 1);
  assert.equal(output.database.sha256_before, beforeSha);
  assert.equal(output.database.sha256_after, beforeSha);
  assert.equal(output.database.integrity, 'ok');
  assert.equal(output.database.journal_mode, 'delete');

  assert.equal(fileSha256(dbPath), beforeSha);
  assert.equal(fs.statSync(dbPath).mtimeMs, beforeStat.mtimeMs);
  assert.deepEqual(slugReportFiles(dir), []);
  assert.deepEqual(tokenInventoryFiles(dir), []);
  assert.deepEqual(backupDirs(dir), []);
  assert.ok(!result.stdout.includes(LEGACY.resourceRules));
  assert.ok(!result.stdout.includes(EXPECTED.resourceRules));
});

test('report 只写 0600 映射 JSON/Markdown，不写 DB', () => {
  const { dir, dbPath } = fixture();
  const beforeSha = fileSha256(dbPath);
  const result = run(SLUG_SCRIPT, ['--report', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(result.status, 0, result.stderr);
  const files = slugReportFiles(dir);
  assert.equal(files.length, 1);
  assert.equal(modeOf(files[0]), '600');
  const markdown = files[0].replace(/\.json$/, '.md');
  assert.ok(fs.existsSync(markdown));
  assert.equal(modeOf(markdown), '600');

  const report = JSON.parse(fs.readFileSync(files[0], 'utf8'));
  assert.equal(report.schema, 'subdeck.slug-migration');
  assert.equal(report.version, 1);
  assert.equal(report.mode, 'report');
  assert.equal(report.entries.length, 22);
  assert.equal(report.summary.objects, 22);
  assert.equal(report.summary.update, 21);
  assert.equal(report.mcp_tool_prefix_changes.length, 3);
  assert.equal(report.warnings[0].code, 'HIDDEN_MIRROR_MISSING');
  const rules = report.entries.find((entry) => entry.table === 'resources' && entry.id === 1);
  assert.equal(rules.old_slug, LEGACY.resourceRules);
  assert.equal(rules.new_slug, EXPECTED.resourceRules);
  assert.equal(rules.new_path, `/rules/proxy/${EXPECTED.resourceRules}.list`);
  assert.equal(rules.client_action, '更新 mihomo/Nikki 规则/订阅地址');
  const family = report.entries.find((entry) => entry.table === 'settings');
  assert.equal(family.key, 'family_status_page_slug');
  assert.equal(family.new_slug, EXPECTED.family);
  assert.equal(family.new_path, `/status/${EXPECTED.family}`);
  const ai = report.entries.find((entry) => entry.table === 'aggregates' && entry.id === 2);
  assert.equal(ai.new_path, `/cc/${ai.new_slug}`);

  assert.equal(fileSha256(dbPath), beforeSha);
  assert.deepEqual(backupDirs(dir), []);
  assert.deepEqual(tokenInventoryFiles(dir), []);
  assert.ok(!result.stdout.includes(LEGACY.resourceRules));
  assert.ok(!result.stdout.includes(EXPECTED.resourceRules));
});

function expectApplyArtifacts(dir, dbPath) {
  const backups = backupDirs(dir);
  assert.equal(backups.length, 1);
  assert.equal(modeOf(backups[0]), '700');
  assert.equal(modeOf(path.join(backups[0], 'subdeck.db')), '600');
  assert.equal(modeOf(path.join(backups[0], 'manifest.json')), '600');
  assert.equal(modeOf(path.join(backups[0], 'SHA256SUMS')), '600');
  assert.equal(modeOf(path.join(backups[0], 'secret.key')), '600');
  const manifest = JSON.parse(fs.readFileSync(path.join(backups[0], 'manifest.json'), 'utf8'));
  assert.equal(manifest.integrity.integrity, 'ok');
  assert.equal(manifest.integrity.foreign_keys, 'ok');
  assert.equal(manifest.source.path, dbPath);
  assert.equal(manifest.secret_key.present, true);

  const reports = slugReportFiles(dir);
  assert.equal(reports.length, 1);
  assert.equal(modeOf(reports[0]), '600');
  const report = JSON.parse(fs.readFileSync(reports[0], 'utf8'));
  assert.equal(report.mode, 'apply');
  assert.equal(report.entries.length, 22);
  assert.equal(report.database.integrity, 'ok');
  return report;
}

function expectTokenInventory(dir, createdToken) {
  const inventories = tokenInventoryFiles(dir);
  assert.equal(inventories.length, 1);
  assert.equal(modeOf(inventories[0]), '600');
  assert.equal(modeOf(path.dirname(inventories[0])), '700');
  const inventory = JSON.parse(fs.readFileSync(inventories[0], 'utf8'));
  assert.equal(inventory.summary.created, 1);
  assert.equal(inventory.summary.skipped_existing, 2);
  assert.equal(inventory.entries.length, 3);
  const created = inventory.entries.find((entry) => entry.action === 'created');
  assert.match(created.token, /^sk-[A-Za-z0-9]{48}$/);
  assert.equal(created.length, 51);
  assert.equal(created.mask, `${created.token.slice(0, 4)}…${created.token.slice(-4)}`);
  if (createdToken) assert.equal(created.token, createdToken);
  const skipped = inventory.entries.filter((entry) => entry.action === 'skipped_existing');
  assert.equal(skipped.length, 2);
  for (const entry of skipped) {
    assert.equal(entry.has_token, true);
    assert.equal(Object.hasOwn(entry, 'token'), false);
  }
  return created;
}

test('apply：备份、映射报告与 Token 清单均为 0600', () => {
  const { dir, dbPath } = fixture();
  const result = run(SLUG_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes('backup='));
  assert.ok(result.stdout.includes('token_inventory='));

  expectApplyArtifacts(dir, dbPath);
  expectTokenInventory(dir);
});

test('apply：slug/Token 按计划更新，行数与 schema 不变', () => {
  const { dir, dbPath } = fixture();
  const beforeCounts = rowCounts(dbPath);
  const beforeSchema = schemaHash(dbPath);
  const beforeTokens = tokenRecords(dbPath);
  const result = run(SLUG_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(result.status, 0, result.stderr);
  const created = expectTokenInventory(dir);

  assert.deepEqual(rowCounts(dbPath), beforeCounts);
  assert.equal(schemaHash(dbPath), beforeSchema);
  const slugs = fixtureSlugs(dbPath);
  assert.equal(slugs.resources[0].slug, EXPECTED.resourceRules);
  assert.equal(slugs.resources[1].slug, EXPECTED.resourceChinese);
  assert.equal(slugs.resources[6].slug, EXPECTED.resourceReserved);
  assert.equal(slugs.aggregates[0].slug, EXPECTED.aggregateConflict);
  assert.equal(slugs.aggregates[2].slug, EXPECTED.aggregateProfile);
  assert.equal(slugs.mcp_servers[0].slug, EXPECTED.mcpServerReserved);
  assert.equal(slugs.mcp_members[1].slug, EXPECTED.memberTwo);
  assert.equal(slugs.family, EXPECTED.family);

  const afterTokens = tokenRecords(dbPath);
  assert.equal(afterTokens.get(2), created.token);
  assert.equal(afterTokens.get(3), beforeTokens.get(3));
  assert.equal(afterTokens.get(8), beforeTokens.get(8));
  assert.equal(afterTokens.get(1), null);
  const db = new Database(dbPath, { readOnly: true });
  try {
    assert.equal(
      db.prepare('SELECT access_token FROM resources WHERE id = 1').get().access_token,
      LEGACY.resourceToken,
    );
    for (const row of db.prepare('SELECT id, slug FROM resources').all()) {
      assert.match(row.slug, /^[a-z0-9]+(-[a-z0-9]+)*$/);
      assert.ok(row.slug.length <= 56);
    }
  } finally {
    db.close();
  }
});

test('幂等：第二次 dry-run 零差异，第二次 apply noop 且不建备份/清单', () => {
  const { dir, dbPath } = fixture();
  const first = run(SLUG_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(first.status, 0, first.stderr);
  const shaAfterFirst = fileSha256(dbPath);
  const backupCount = backupDirs(dir).length;
  const reportCount = slugReportFiles(dir).length;
  const inventoryCount = tokenInventoryFiles(dir).length;

  const secondDry = run(SLUG_SCRIPT, ['--db', dbPath, '--db-kind', 'copy', '--json']);
  assert.equal(secondDry.status, 0, secondDry.stderr);
  const drySummary = JSON.parse(secondDry.stdout).summary;
  assert.equal(drySummary.objects, 22);
  assert.equal(drySummary.update, 0);
  assert.equal(drySummary.keep, 22);
  assert.equal(drySummary.token_created, 0);

  const secondApply = run(SLUG_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(secondApply.status, 0, secondApply.stderr);
  assert.ok(secondApply.stdout.includes('noop'));
  assert.equal(fileSha256(dbPath), shaAfterFirst);
  assert.equal(backupDirs(dir).length, backupCount);
  assert.equal(slugReportFiles(dir).length, reportCount);
  assert.equal(tokenInventoryFiles(dir).length, inventoryCount);
});

test('失败注入：首条 UPDATE 后与提交前回滚，无报告/Token 残留', () => {
  for (const point of ['after-first-slug-update', 'before-commit']) {
    const { dir, dbPath } = fixture();
    const beforeContent = contentHash(dbPath);
    const beforeSchema = schemaHash(dbPath);
    const beforeCounts = rowCounts(dbPath);
    const beforeSha = fileSha256(dbPath);
    const result = run(
      SLUG_SCRIPT,
      ['--apply', `--inject-failure=${point}`, '--db', dbPath, '--db-kind', 'copy'],
      {
        env: { SUBDECK_MIGRATION_TEST: '1' },
      },
    );
    assert.equal(result.status, 1, `${point}: ${result.stderr}`);
    assert.match(result.stderr, /注入失败/);
    assert.equal(contentHash(dbPath), beforeContent, point);
    assert.equal(schemaHash(dbPath), beforeSchema, point);
    assert.deepEqual(rowCounts(dbPath), beforeCounts, point);
    assert.equal(fileSha256(dbPath), beforeSha, point);
    assert.deepEqual(slugReportFiles(dir), [], point);
    assert.deepEqual(tokenInventoryFiles(dir), [], point);
    const secrets = path.join(dir, 'secrets');
    if (fs.existsSync(secrets)) {
      assert.deepEqual(listFiles(secrets, /\.tmp-/), [], point);
    }
  }
});

test('Token 脚本：只补 ai/profile 空值，0600 清单与幂等', () => {
  const { dir, dbPath } = fixture();
  const beforeSha = fileSha256(dbPath);
  const beforeTokens = tokenRecords(dbPath);
  const dry = run(TOKEN_SCRIPT, ['--db', dbPath, '--db-kind', 'copy', '--json']);
  assert.equal(dry.status, 0, dry.stderr);
  const drySummary = JSON.parse(dry.stdout).summary;
  assert.equal(drySummary.token_created, 1);
  assert.equal(drySummary.token_skipped, 2);
  assert.equal(fileSha256(dbPath), beforeSha);
  assert.deepEqual(tokenInventoryFiles(dir), []);
  assert.deepEqual(backupDirs(dir), []);

  const apply = run(TOKEN_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(apply.status, 0, apply.stderr);
  const inventories = tokenInventoryFiles(dir);
  assert.equal(inventories.length, 1);
  assert.equal(modeOf(inventories[0]), '600');
  const inventory = JSON.parse(fs.readFileSync(inventories[0], 'utf8'));
  assert.equal(inventory.summary.created, 1);
  assert.equal(inventory.summary.skipped_existing, 2);
  const created = inventory.entries.find((entry) => entry.action === 'created');
  const afterTokens = tokenRecords(dbPath);
  assert.equal(afterTokens.get(created.id), created.token);
  assert.equal(afterTokens.get(3), beforeTokens.get(3));
  assert.equal(afterTokens.get(8), beforeTokens.get(8));
  assert.equal(afterTokens.get(1), null);
  assert.equal(backupDirs(dir).length, 1);
  assert.equal(modeOf(backupDirs(dir)[0]), '700');

  const shaAfter = fileSha256(dbPath);
  const second = run(TOKEN_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(second.status, 0, second.stderr);
  assert.ok(second.stdout.includes('noop'));
  assert.equal(fileSha256(dbPath), shaAfter);
  assert.equal(tokenInventoryFiles(dir).length, 1);
  assert.equal(backupDirs(dir).length, 1);

  const unsupported = run(TOKEN_SCRIPT, ['--report', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(unsupported.status, 1);
  assert.match(unsupported.stderr, /不支持 --report/);
});

test('CLI 防护：注入参数必须显式测试环境；apply 拒绝真库母本目录', () => {
  const { dir, dbPath } = fixture();
  const beforeSha = fileSha256(dbPath);
  const result = run(SLUG_SCRIPT, [
    '--apply',
    '--inject-failure=before-commit',
    '--db',
    dbPath,
    '--db-kind',
    'copy',
  ]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SUBDECK_MIGRATION_TEST=1/);
  assert.equal(fileSha256(dbPath), beforeSha);
  assert.deepEqual(backupDirs(dir), []);

  // 公开仓库不再内置内部母本路径；默认 denylist 由 SUBDECK_REALTEST_MASTER_ROOT 注入。
  // 这里显式传 forbiddenRoots 验证同一守卫语义。
  const realtestRoot = ['', 'var', 'lib', 'subdeck-realtest'].join('/');
  const realtestMasterDb = [realtestRoot, 'p0-2026-11-09', 'subdeck.db'].join('/');
  assert.throws(
    () => assertApplyTargetAllowed(realtestMasterDb, { forbiddenRoots: [realtestRoot] }),
    /拒绝写入真库母本目录/,
  );
  assert.doesNotThrow(() => assertApplyTargetAllowed(dbPath));
});

test('M-1 提交后落盘失败：临时报告/清单可恢复，重跑 noop 不静默', () => {
  const { dir, dbPath } = fixture();
  const beforeSha = fileSha256(dbPath);
  const failed = run(
    SLUG_SCRIPT,
    ['--apply', '--inject-failure=after-commit', '--db', dbPath, '--db-kind', 'copy'],
    {
      env: { SUBDECK_MIGRATION_TEST: '1' },
    },
  );
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /提交已完成但迁移清单落盘失败/);
  assert.match(failed.stderr, /--recover/);
  assert.notEqual(fileSha256(dbPath), beforeSha);
  assert.equal(fixtureSlugs(dbPath).resources[0].slug, EXPECTED.resourceRules);

  const pendingReports = listFiles(dir, /^\.slug-migration-.*\.json\.tmp-/);
  assert.equal(pendingReports.length, 1);
  assert.equal(modeOf(pendingReports[0]), '600');
  const pendingReport = JSON.parse(fs.readFileSync(pendingReports[0], 'utf8'));
  assert.equal(pendingReport.mode, 'apply');
  assert.equal(pendingReport.entries.length, 22);
  assert.equal(pendingReport.database.sha256_after, '');
  const pendingTokens = listFiles(path.join(dir, 'secrets'), /^\.access-tokens-.*\.tmp-/);
  assert.equal(pendingTokens.length, 1);
  const pendingToken = JSON.parse(fs.readFileSync(pendingTokens[0], 'utf8'));
  assert.equal(pendingToken.summary.created, 1);
  assert.match(
    pendingToken.entries.find((entry) => entry.action === 'created').token,
    /^sk-[A-Za-z0-9]{48}$/,
  );

  const noop = run(SLUG_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(noop.status, 0, noop.stderr);
  assert.ok(noop.stdout.includes('noop'));
  assert.match(noop.stderr, /未落盘的迁移清单临时文件/);
  assert.match(noop.stderr, /--recover/);

  const recovered = run(SLUG_SCRIPT, ['--recover', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(recovered.status, 0, recovered.stderr);
  const reports = slugReportFiles(dir);
  assert.equal(reports.length, 1);
  assert.equal(modeOf(reports[0]), '600');
  const report = JSON.parse(fs.readFileSync(reports[0], 'utf8'));
  assert.equal(report.database.sha256_after, fileSha256(dbPath));
  assert.equal(report.entries.length, 22);
  assert.equal(tokenInventoryFiles(dir).length, 1);
  assert.equal(modeOf(tokenInventoryFiles(dir)[0]), '600');
  assert.deepEqual(listFiles(dir, /\.tmp-/), []);
});

test('M-1 Markdown 改名失败：--recover 仅补 Markdown', () => {
  const { dir, dbPath } = fixture();
  const failed = run(
    SLUG_SCRIPT,
    ['--apply', '--inject-failure=after-commit', '--db', dbPath, '--db-kind', 'copy'],
    {
      env: { SUBDECK_MIGRATION_TEST: '1' },
    },
  );
  assert.equal(failed.status, 1, failed.stderr);
  const [tempJson] = listFiles(dir, /^\.slug-migration-.*\.json\.tmp-/);
  const finalJson = path.join(
    dir,
    path
      .basename(tempJson)
      .replace(/^\./, '')
      .replace(/\.tmp-.*$/, ''),
  );
  const report = JSON.parse(fs.readFileSync(tempJson, 'utf8'));
  report.database.sha256_after = fileSha256(dbPath);
  fs.writeFileSync(finalJson, `${JSON.stringify(report, null, 2)}\n`);
  fs.chmodSync(finalJson, 0o600);
  fs.unlinkSync(tempJson);
  assert.equal(listFiles(dir, /^\.slug-migration-.*\.md\.tmp-/).length, 1);

  const noop = run(SLUG_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(noop.status, 0, noop.stderr);
  assert.match(noop.stderr, /\.md\.tmp-/);

  const recovered = run(SLUG_SCRIPT, ['--recover', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(recovered.status, 0, recovered.stderr);
  const markdown = path.join(dir, path.basename(finalJson).replace(/\.json$/, '.md'));
  assert.equal(modeOf(markdown), '600');
  assert.match(fs.readFileSync(markdown, 'utf8'), /迁移/);
  assert.deepEqual(listFiles(dir, /\.tmp-/), []);
  assert.equal(tokenInventoryFiles(dir).length, 1);
});

test('M-1 恢复前校验临时报告与目标库一致，不匹配拒绝改名', () => {
  const first = fixture();
  const failed = run(
    SLUG_SCRIPT,
    ['--apply', '--inject-failure=after-commit', '--db', first.dbPath, '--db-kind', 'copy'],
    {
      env: { SUBDECK_MIGRATION_TEST: '1' },
    },
  );
  assert.equal(failed.status, 1, failed.stderr);
  const second = fixture();
  const otherDb = path.join(first.dir, 'other.db');
  fs.copyFileSync(second.dbPath, otherDb);

  const recovered = run(SLUG_SCRIPT, ['--recover', '--db', otherDb, '--db-kind', 'copy']);
  assert.equal(recovered.status, 1);
  assert.match(recovered.stderr, /不一致/);
  assert.deepEqual(listFiles(first.dir, /^slug-migration-.*\.json$/), []);
  assert.equal(listFiles(first.dir, /^\.slug-migration-.*\.tmp-/).length, 2);
});

test('M-1 Token 脚本提交后落盘失败：临时清单可恢复', () => {
  const { dir, dbPath } = fixture();
  const failed = run(
    TOKEN_SCRIPT,
    ['--apply', '--inject-failure=after-commit', '--db', dbPath, '--db-kind', 'copy'],
    {
      env: { SUBDECK_MIGRATION_TEST: '1' },
    },
  );
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /提交已完成但 Token 清单落盘失败/);
  assert.match(failed.stderr, /--recover/);
  const pending = listFiles(path.join(dir, 'secrets'), /^\.access-tokens-.*\.tmp-/);
  assert.equal(pending.length, 1);
  assert.equal(modeOf(pending[0]), '600');

  const noop = run(TOKEN_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(noop.status, 0, noop.stderr);
  assert.ok(noop.stdout.includes('noop'));
  assert.match(noop.stderr, /--recover/);

  const recovered = run(TOKEN_SCRIPT, ['--recover', '--db', dbPath, '--db-kind', 'copy']);
  assert.equal(recovered.status, 0, recovered.stderr);
  const inventories = tokenInventoryFiles(dir);
  assert.equal(inventories.length, 1);
  assert.equal(modeOf(inventories[0]), '600');
  const inventory = JSON.parse(fs.readFileSync(inventories[0], 'utf8'));
  const created = inventory.entries.find((entry) => entry.action === 'created');
  assert.equal(tokenRecords(dbPath).get(created.id), created.token);
  assert.deepEqual(listFiles(dir, /\.tmp-/), []);
});

test('M-2 symlink/realpath/inode 防护与生产 apply 双重确认', () => {
  const { dir, dbPath } = fixture();
  const link = path.join(dir, 'link.db');
  fs.symlinkSync(dbPath, link);
  assert.throws(() => assertApplyTargetAllowed(link), /符号链接/);
  const refused = run(SLUG_SCRIPT, ['--apply', '--db', link, '--db-kind', 'copy']);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /符号链接/);
  assert.deepEqual(backupDirs(dir), []);

  const realDir = path.join(dir, 'real');
  fs.mkdirSync(realDir);
  fs.copyFileSync(dbPath, path.join(realDir, 'subdeck.db'));
  const linkDir = path.join(dir, 'link-dir');
  fs.symlinkSync(realDir, linkDir);
  const viaLinkDir = path.join(linkDir, 'subdeck.db');
  assert.doesNotThrow(() => assertApplyTargetAllowed(viaLinkDir));
  assert.throws(
    () => assertApplyTargetAllowed(viaLinkDir, { forbiddenRoots: [realDir] }),
    /真库母本目录/,
  );

  const identity = assertApplyTargetAllowed(dbPath);
  const moved = `${dbPath}.moved`;
  fs.renameSync(dbPath, moved);
  fs.copyFileSync(moved, dbPath);
  assert.throws(() => assertApplyTargetAllowed(dbPath, { expected: identity }), /inode/);

  const beforeSha = fileSha256(dbPath);
  const missing = run(SLUG_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'prod']);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /双重确认/);
  const flagOnly = run(SLUG_SCRIPT, [
    '--apply',
    '--db',
    dbPath,
    '--db-kind',
    'prod',
    '--confirm-production',
  ]);
  assert.equal(flagOnly.status, 1);
  assert.match(flagOnly.stderr, /SUBDECK_MIGRATION_CONFIRM_PRODUCTION/);
  assert.equal(fileSha256(dbPath), beforeSha);
  assert.deepEqual(backupDirs(dir), []);

  const both = run(
    SLUG_SCRIPT,
    ['--apply', '--db', dbPath, '--db-kind', 'prod', '--confirm-production'],
    { env: { SUBDECK_MIGRATION_CONFIRM_PRODUCTION: '1' } },
  );
  assert.equal(both.status, 0, both.stderr);
  assert.equal(backupDirs(dir).length, 1);
  const tokenGate = run(TOKEN_SCRIPT, ['--apply', '--db', dbPath, '--db-kind', 'prod']);
  assert.equal(tokenGate.status, 1);
  assert.match(tokenGate.stderr, /双重确认/);
});

test('L-2 只读稳定性检查覆盖 WAL 内容变化并忽略 -shm 读标记', () => {
  const { dbPath } = fixture();
  const before = sidecarState(dbPath);
  assert.deepEqual(before, { wal: '', shm: '' });
  fs.writeFileSync(`${dbPath}-wal`, '');
  try {
    // 不存在与 0 字节 WAL 都视为空，不算数据变化。
    assert.doesNotThrow(() => assertStableRead(dbPath, fileSha256(dbPath), before));
    fs.writeFileSync(`${dbPath}-wal`, 'wal-content-changed');
    assert.throws(() => assertStableRead(dbPath, fileSha256(dbPath), before), /发生变化/);
    const withWal = sidecarState(dbPath);
    assert.notEqual(withWal.wal, '');
    fs.writeFileSync(`${dbPath}-wal`, 'wal-content-changed-again');
    assert.throws(() => assertStableRead(dbPath, fileSha256(dbPath), withWal), /发生变化/);
  } finally {
    fs.rmSync(`${dbPath}-wal`, { force: true });
  }
  assert.doesNotThrow(() => assertStableRead(dbPath, fileSha256(dbPath), sidecarState(dbPath)));
});

test('L-3 settings 分支更新未命中 changes===1 时抛错', () => {
  const { dbPath } = fixture();
  const db = new Database(dbPath);
  try {
    db.prepare("DELETE FROM settings WHERE key = 'family_status_page_slug'").run();
    assert.throws(
      () =>
        applySlugUpdates(db, [
          {
            table: 'settings',
            key: 'family_status_page_slug',
            action: 'update',
            new_slug: 'status',
          },
        ]),
      /settings/,
    );
  } finally {
    db.close();
  }
});

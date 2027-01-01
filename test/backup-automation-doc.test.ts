/*
 * AC-05/A11 文档与契约：版本位点、CHANGELOG、usage/architecture/en docs 关键术语、
 * 管理端无恢复/解密/下载入口、无 S3 契约。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { API_ROUTES } from '../src/http/fastify/contracts/index.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

function read(relative: string) {
  return fs.readFileSync(path.join(REPO_ROOT, relative), 'utf8');
}

test('AC-11 版本位点：package.json / README / CHANGELOG / OpenAPI 一致', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.match(pkg.version, /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
  assert.match(read('README.md'), new RegExp(`当前版本：\\*\\*${pkg.version}\\*\\*`));
  assert.match(read('README.en.md'), new RegExp(`Current version: \\*\\*${pkg.version}\\*\\*`));
  assert.match(
    read('CHANGELOG.md'),
    new RegExp(`### ${pkg.version.replaceAll('.', '\\.')}（\\d{4}-\\d{2}-\\d{2}）`),
  );
  const doc = JSON.parse(read('contracts/openapi.json'));
  assert.equal(doc.info.version, pkg.version);
  assert.match(read('src/shared/agent-version.ts'), new RegExp(`AGENT_VERSION = '${pkg.version}'`));
});

test('AC-11 文档覆盖：自动备份/WebDAV/加密口令/恢复 CLI/冷备边界/回退', () => {
  const usage = read('docs/usage.md');
  for (const term of [
    '自动备份与异地副本',
    'BACKUP_PASSPHRASE',
    'dist/scripts/backup-decrypt.js',
    'dist/scripts/db-restore.js',
    '仅 HTTPS',
    '默认不订阅',
    '口令丢失',
    'substore/',
    'victoriametrics/',
    '回退旧版本不能只换镜像',
    '清理未完成',
  ]) {
    assert.ok(usage.includes(term), `usage.md 缺少「${term}」`);
  }
  assert.ok(!usage.includes('回退到 4.7.0 只需换回镜像'), 'usage.md 不得保留旧回退文案');
  const architecture = read('docs/architecture.md');
  assert.ok(architecture.includes('startBackupAuto'));
  assert.ok(architecture.includes('BACKGROUND_TASK_NAMES'));
  const changelog = read('CHANGELOG.md');
  for (const term of [
    '备份自动化与异地副本',
    'BACKUP_PASSPHRASE',
    'WebDAV',
    '默认关闭',
    '不新增数据库',
    'S3',
  ]) {
    assert.ok(changelog.includes(term), `CHANGELOG 缺少「${term}」`);
  }
  const enDeployment = read('docs/en/deployment.md');
  for (const term of [
    'Automated local backups',
    'BACKUP_PASSPHRASE',
    'backup-decrypt.js',
    'WebDAV',
  ]) {
    assert.ok(enDeployment.includes(term), `en/deployment.md 缺少「${term}」`);
  }
  const enSecurity = read('docs/en/security.md');
  for (const term of ['Automated backup WebDAV', 'BACKUP_PASSPHRASE', 'unsafe_redirect']) {
    assert.ok(enSecurity.includes(term), `en/security.md 缺少「${term}」`);
  }
  assert.ok(read('docs/schema-3.0.md').includes('backup_remote_password_cipher'));
});

test('B10/W1-1/M21 文档同步：WAL、冷备范围、008 登记与 allow-data-root', () => {
  const usage = read('docs/usage.md');
  for (const stale of ['scripts/db-restore.mjs', '只解除 `/data` 与仓库 `data/` 的路径限制']) {
    assert.ok(!usage.includes(stale), `usage.md 仍残留过时内容：${stale}`);
  }
  for (const term of [
    'journal_mode=WAL',
    'NFS',
    'SMB',
    'SUB_DECK_SQLITE_JOURNAL_MODE=delete',
    '完整冷备与恢复',
    '包内包含 subdeck.db、secret.key、manifest.json 与 SHA256SUMS；不含 substore/ 与 victoriametrics/。',
  ]) {
    assert.ok(usage.includes(term), `usage.md 缺少 WAL/冷备说明「${term}」`);
  }
  const enDeployment = read('docs/en/deployment.md');
  for (const term of [
    'SQLite storage mode (WAL + FULL)',
    'NFS',
    'SMB',
    'SUB_DECK_SQLITE_JOURNAL_MODE=delete',
    'does not support',
  ]) {
    assert.ok(enDeployment.includes(term), `en/deployment.md 缺少「${term}」`);
  }
  assert.ok(
    !enDeployment.includes('Rolling back to 4.7.0 only requires the previous image'),
    'en/deployment.md 不得保留旧回退文案',
  );
  assert.ok(
    !enDeployment.includes('only lifts the `/data` and repository `data/` restriction'),
    'en/deployment.md 不得声称 --allow-data-root 解除仓库 data 限制',
  );
  const schemaDoc = read('docs/schema-3.0.md');
  for (const term of [
    '008',
    'remove_unused_columns',
    'tvbox_cache',
    '001–023',
    'schema_migrations',
  ]) {
    assert.ok(schemaDoc.includes(term), `schema-3.0.md 缺少 008 登记「${term}」`);
  }
  const archivedUpgrade = 'docs/archive/migrations/3.0-upgrade.md';
  assert.ok(
    !fs.existsSync(archivedUpgrade) ||
      !read(archivedUpgrade).includes('只解除 `/data` 与仓库 `data/`'),
    '归档 3.0-upgrade.md 不得声称 --allow-data-root 解除仓库 data 限制',
  );
});

test('AC-05/AC-11 契约与管理端入口：四个新操作、无恢复/解密/下载/浏览、无 S3', () => {
  const operations = new Set(API_ROUTES.map((route) => route.operationId));
  for (const id of [
    'settingsBackupAutoGet',
    'settingsBackupAutoUpdate',
    'settingsBackupAutoStatus',
    'settingsBackupAutoRun',
  ]) {
    assert.ok(operations.has(id), `缺少操作 ${id}`);
  }
  const backupRoutes = API_ROUTES.filter((route) => route.path.includes('/settings/backup'));
  for (const route of backupRoutes) {
    assert.doesNotMatch(
      route.path,
      /(restore|decrypt|download|browse|files|s3|object)/i,
      `管理端不得提供恢复/解密/下载/S3 入口：${route.path}`,
    );
  }
  const doc = JSON.parse(read('contracts/openapi.json'));
  const autoPath = doc.paths['/api/v1/settings/backup/auto'];
  assert.ok(autoPath.get);
  assert.ok(autoPath.put);
  assert.equal(autoPath.get.operationId, 'settingsBackupAutoGet');
  assert.equal(autoPath.put.operationId, 'settingsBackupAutoUpdate');
  assert.ok(doc.paths['/api/v1/settings/backup/auto/status'].get);
  assert.ok(doc.paths['/api/v1/settings/backup/auto/run'].post);
  assert.ok(!Object.keys(doc.paths).some((item) => /backup.*(s3|restore|decrypt)/i.test(item)));
});

test('AC-10 恢复/回滚文档：非 --force、FK 冲突与极端回滚失败人工恢复脚本口径', () => {
  const usage = read('docs/usage.md');
  const enDeployment = read('docs/en/deployment.md');
  const archivedUpgrade = 'docs/archive/migrations/3.0-upgrade.md';
  const upgrade = fs.existsSync(archivedUpgrade) ? read(archivedUpgrade) : '';
  for (const term of [
    '--recover-rollback',
    '恢复未完成，需人工处理',
    '外键冲突',
    '拒绝判定在任何目录权限修改之前完成',
    '.rollback-',
  ]) {
    assert.ok(usage.includes(term), `usage.md 缺少恢复口径：${term}`);
  }
  for (const term of [
    '--recover-rollback',
    'restricted `.rollback-<stamp>-*`',
    'foreign-key conflicts',
    'requires manual handling',
    'directory permissions',
  ]) {
    assert.ok(enDeployment.includes(term), `docs/en/deployment.md 缺少恢复口径：${term}`);
  }
  if (upgrade) {
    for (const term of [
      '--recover-rollback',
      '--rollback-stamp',
      '恢复未完成，需人工处理',
      'RESTORE_ROLLBACK_FAILED',
    ]) {
      assert.ok(upgrade.includes(term), `归档 3.0-upgrade.md 缺少人工恢复口径：${term}`);
    }
  }
  assert.ok(!usage.includes('任何失败都会自动还原'));
  assert.ok(
    !enDeployment.includes(
      'if any step fails after replacement starts, the previous database, key and sidecars are restored',
    ),
  );
});

test('Phase 5 批 3 文档：升级操作顺序、备份恢复演练、回滚点定义与 db-migrate 定位', () => {
  const usage = read('docs/usage.md');
  for (const term of [
    '升级操作顺序',
    '回滚点定义与保留',
    '备份恢复演练',
    '`db-migrate apply` 何时需要',
    '停服之后',
    '启动新镜像之前',
    '缺少迁移文件',
    '只前进不回退',
    '目标目录已有数据；如确认覆盖请使用 --force',
    '不要据此写成已验证',
  ]) {
    assert.ok(usage.includes(term), `usage.md 缺少 Phase 5 批 3 口径：${term}`);
  }
  assert.ok(!usage.includes('之后按需执行迁移'), 'usage.md 的回滚与迁移仍残留旧措辞');
  const enDeployment = read('docs/en/deployment.md');
  for (const term of ['Upgrade order', 'rollback point', 'only moves forward']) {
    assert.ok(enDeployment.includes(term), `docs/en/deployment.md 缺少 Phase 5 批 3 要点：${term}`);
  }
  const fixture = read('docs/test-data-fixture.md');
  for (const term of [
    '当前状态',
    '生产快照 → 重生成（标准步骤与判定）',
    '待生产只读快照源',
    'SUBDECK_FIXTURE_DENY_DOMAINS',
  ]) {
    assert.ok(fixture.includes(term), `test-data-fixture.md 缺少 Phase 5 批 3 口径：${term}`);
  }
});

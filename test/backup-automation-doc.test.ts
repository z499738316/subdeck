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
  assert.ok(architecture.includes('18 项'));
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
    '001–008',
    'schema_migrations',
  ]) {
    assert.ok(schemaDoc.includes(term), `schema-3.0.md 缺少 008 登记「${term}」`);
  }
  assert.ok(
    !read('docs/migrations/3.0-upgrade.md').includes('只解除 `/data` 与仓库 `data/`'),
    '3.0-upgrade.md 不得声称 --allow-data-root 解除仓库 data 限制',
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

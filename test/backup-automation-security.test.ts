/*
 * 安全红线接线：静态层拒绝备份扩展名、logger 脱敏 passphrase、新路由全部 Cookie-only、
 * CSRF/Origin 未豁免、迁移清单固定（001–010；既有迁移不得修改/删除，不依赖未提交状态）、
 * 访问日志不回显凭据。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { buildApp } from '../src/composition/fastify-app.js';
import type { BuiltApp } from '../src/composition/fastify-app.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createLogger } from '../src/infra/logger.js';
import { isCookieOnlyRoute } from '../src/modules/auth/pat/policy.js';
import { closeB3b } from './helpers/b3b-app.ts';
import { createBackupApp } from './helpers/backup-app.ts';
import { createStaticFixture } from './helpers/static-fixture.ts';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

type InjectedApp = BuiltApp & {
  inject: (options: {
    method: string;
    url: string;
    headers?: Record<string, string>;
    payload?: string;
  }) => Promise<{
    statusCode: number;
    payload: string;
    headers: Record<string, string | string[] | undefined>;
  }>;
};

type RouteAuthConfig = {
  auth?: boolean;
  csrf?: boolean;
};

type BackupAppOptions = {
  withSecretKey?: boolean;
  env?: Record<string, string | undefined>;
};

test('静态层：备份包/密钥扩展名即使误放进 public/ 也 404', async (t) => {
  const fixture = createStaticFixture('subdeck-backup-static-');
  t.after(() => fixture.cleanup());
  for (const name of [
    'subdeck-backup-20260101T030000Z-abcdef.tar.gz',
    'subdeck-backup-20260101T030000Z-abcdef.tar.gz.enc',
    'evil.enc',
    'subdeck.db',
    'secret.key',
  ]) {
    fs.writeFileSync(path.join(fixture.root, name), 'SENTINEL');
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-backup-static-data-'));
  const { db } = initDb({ dataDir: dir });
  const app = (await buildApp({ db, dataDir: dir, staticRoot: fixture.root })) as InjectedApp;
  t.after(async () => {
    await app.close?.();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  for (const name of [
    'subdeck-backup-20260101T030000Z-abcdef.tar.gz',
    'subdeck-backup-20260101T030000Z-abcdef.tar.gz.enc',
    'evil.enc',
    'subdeck.db',
    'secret.key',
  ]) {
    const res = await app.inject({ method: 'GET', url: `/${name}` });
    assert.equal(res.statusCode, 404, name);
    assert.ok(!res.payload.includes('SENTINEL'), name);
  }
  assert.equal((await app.inject({ method: 'GET', url: '/favicon.svg' })).statusCode, 200);
});

test('logger：passphrase / BACKUP_PASSPHRASE 值不进入日志', () => {
  const lines: string[] = [];
  const logger = createLogger({ sink: (line) => lines.push(line) });
  logger.info('backup config', {
    passphrase: 'SENTINEL-PASSPHRASE',
    BACKUP_PASSPHRASE: 'SENTINEL-PASSPHRASE',
  });
  logger.info('BACKUP_PASSPHRASE=SENTINEL-PASSPHRASE passphrase: SENTINEL-PASSPHRASE');
  const text = lines.join('\n');
  assert.ok(!text.includes('SENTINEL-PASSPHRASE'), text);
});

test('路由：四个新接口全部 Cookie-only、无 auth/csrf 豁免、迁移清单固定', async (t) => {
  const ctx = await createBackupApp({ env: {} } as BackupAppOptions);
  t.after(() => closeB3b(ctx));
  const routes = ctx.app.routeManifest.filter((route) =>
    route.url.startsWith('/api/v1/settings/backup/auto'),
  );
  assert.equal(routes.length, 4);
  for (const route of routes) {
    for (const method of route.methods) {
      assert.equal(isCookieOnlyRoute(route.url, method), true, `${method} ${route.url}`);
    }
    assert.notEqual(
      (route.config as RouteAuthConfig | undefined)?.auth,
      false,
      `${route.url} 不得 auth:false`,
    );
    assert.notEqual(
      (route.config as RouteAuthConfig | undefined)?.csrf,
      false,
      `${route.url} 不得 csrf:false`,
    );
  }
  const diff = spawnSync(
    'git',
    ['diff', '--diff-filter=MDR', '--name-status', 'HEAD', '--', 'src/platform/migrations/sql'],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  assert.equal(diff.status, 0);
  assert.equal(diff.stdout.trim(), '', '不得修改、删除或重命名既有数据库迁移');
  // AC-12：按实际迁移文件断言，不依赖“是否已提交”（git ls-files --others 在
  // 提交后为空、干净检出即红）。001–009 已发布，本批允许追加 010，其他多余文件仍阻断。
  const migrationFiles = fs
    .readdirSync(path.join(REPO_ROOT, 'src/platform/migrations/sql'))
    .filter((name) => name.endsWith('.sql'))
    .sort();
  assert.deepEqual(migrationFiles, [
    '001_baseline_3_0.sql',
    '002_monitoring_alerts.sql',
    '003_aggregate_access_keys.sql',
    '004_pat_tokens.sql',
    '005_subscription_node_stats.sql',
    '006_monitoring_assertions_events.sql',
    '007_ai_request_samples.sql',
    '008_remove_unused_columns.sql',
    '009_key_budgets_mcp_versions.sql',
    '010_plugins.sql',
    '011_plugin_host.sql',
    '012_drop_l1_plugins.sql',
    '013_plugin_display_name.sql',
    '014_ai_target_mappings.sql',
  ]);
});

test('访问日志/错误体不回显远程密码与口令', async (t) => {
  const accessLogs: unknown[] = [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-backup-log-data-'));
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = (await buildApp({
    db,
    dataDir: dir,
    accessLogSink: (record) => accessLogs.push(record),
    backupAutoDeps: { env: {} },
  })) as InjectedApp;
  t.after(async () => {
    await app.close?.();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const setup = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    headers: { 'content-type': 'application/json' },
    payload: JSON.stringify({ username: 'admin', password: 'admin-pass-123' }),
  });
  const cookie = String(setup.headers['set-cookie']).split(';')[0];
  const response = await app.inject({
    method: 'PUT',
    url: '/api/v1/settings/backup/auto',
    headers: { 'content-type': 'application/json', cookie },
    payload: JSON.stringify({
      remoteEnabled: true,
      remoteUrl: 'https://dav.example.com/dav/',
      remoteUsername: 'log-user',
      remotePassword: 'log-password-SENTINEL',
    }),
  });
  assert.equal(response.statusCode, 200, response.payload);
  assert.ok(!response.payload.includes('log-password-SENTINEL'));
  assert.ok(!JSON.stringify(accessLogs).includes('log-password-SENTINEL'));
  assert.ok(!JSON.stringify(accessLogs).includes('log-user'));
});

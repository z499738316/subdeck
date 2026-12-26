/*
 * B3a-AC-08：3.0 临时库（空 baseline + 2.10.2 夹具迁移）数据适配验证。
 * 不读写仓库 data/ 与生产库/key；迁移源 SHA 不变；临时目录全部清理。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { decryptCiphertext } from '../src/platform/crypto.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { closeB3a, createB3aApp, inject, setupAdmin } from './helpers/b3a-app.ts';
import { createFixture, sha256File } from './fixtures/2.10.2/seed.ts';
import { FULL_CHAIN_TABLE_COUNT } from './helpers/structure-baseline.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATE_CLI = path.join(REPO_ROOT, 'dist/scripts/migrate-2.10.2-to-3.0.js');
const LEGACY_TABLES = ['family_services', 'family_service_checks'];

type Db = ReturnType<typeof initDb>['db'];
type InjectOptions = {
  method: string;
  url: string;
  headers?: Record<string, string>;
  payload?: string;
};
type InjectResponse = {
  statusCode: number;
  payload: string;
  headers: Record<string, string | string[] | undefined>;
};
type InjectedApp = Awaited<ReturnType<typeof buildApp>> & {
  inject: (options: InjectOptions) => Promise<InjectResponse>;
};

function countOf(db: Db, table: string) {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
  if (row === undefined) throw new Error(`统计 ${table} 行数失败`);
  return row.n;
}

function settingValue(db: Db, key: string) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  if (row === undefined) throw new Error(`设置 ${key} 缺失`);
  return row.value;
}

function tableNames(db: Db) {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all()
    .map((row) => row.name);
}

function columnNames(db: Db, table: string) {
  return db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((row) => row.name);
}

function assertBaselineShape(db: Db) {
  const tables = tableNames(db);
  assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT, tables.join(','));
  for (const table of LEGACY_TABLES) assert.equal(tables.includes(table), false, table);
  const resources = columnNames(db, 'resources');
  assert.equal(resources.includes('ai_key'), false);
  assert.equal(resources.includes('access_token'), false);
  const aggregates = columnNames(db, 'aggregates');
  assert.equal(aggregates.includes('cached_content'), false);
  assert.equal(aggregates.includes('cached_at'), false);
  assert.ok(columnNames(db, 'audit_logs').includes('request_id'));
  assert.ok(columnNames(db, 'access_logs').includes('request_id'));
  const integrity = db.prepare('PRAGMA integrity_check').get();
  assert.ok(integrity);
  assert.equal(integrity.integrity_check, 'ok');
  const migrationsRow = db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get();
  assert.ok(migrationsRow);
  const migrations = migrationsRow.n;
  assert.ok(Number(migrations) >= 1);
}

test('空 baseline：三域主路径落在 3.0 库，auth_sessions 0 行，审计 request_id 对齐', async (t) => {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { app, db } = context;
  assertBaselineShape(db);

  const { cookie } = await setupAdmin(app);
  const request = inject(app, cookie);
  // 批次 5：aiModel 从通用设置更新移除（422）；改用常规字段验证落库与审计链。
  const update = await request('PUT', '/api/v1/settings', { icpNumber: '测试备案号' });
  assert.equal(update.statusCode, 200);
  const requestId = update.headers['x-request-id'];
  const audit = db
    .prepare("SELECT request_id FROM audit_logs WHERE action = 'settings.update'")
    .get();
  assert.ok(audit);
  assert.equal(audit.request_id, requestId);
  // 批次 5：ai_model 不再经通用设置更新写入（改走工作台配置端点）。
  const icpRow = db.prepare("SELECT value FROM settings WHERE key = 'icp_number'").get();
  assert.ok(icpRow);
  assert.equal(icpRow.value, '测试备案号');

  const logs = await request('GET', '/api/v1/logs/access');
  assert.equal(logs.statusCode, 200);
  const traffic = await request('GET', '/api/v1/stats/traffic');
  assert.equal(traffic.statusCode, 200);
  const holidays = await request('GET', '/api/v1/settings/ai-holidays');
  assert.equal(holidays.statusCode, 200);

  const changed = await request('PUT', '/api/v1/settings/password', {
    currentPassword: 'admin-pass-123',
    newPassword: 'admin-pass-456',
  });
  assert.equal(changed.statusCode, 200);
  const sessionCount = db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get();
  assert.ok(sessionCount);
  assert.equal(sessionCount.n, 0);
});

test('2.10.2 夹具迁移：表 46、无 legacy 列、密文可解、audit 可读、派生表为空', async (t) => {
  const fixture = createFixture();
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-b3a-migrate-'));
  t.after(() => {
    fs.rmSync(fixture.dir, { recursive: true, force: true });
    fs.rmSync(target, { recursive: true, force: true });
  });

  const sourceShaBefore = sha256File(fixture.dbPath);
  const migrated = spawnSync(
    process.execPath,
    [
      MIGRATE_CLI,
      '--source-db',
      fixture.dbPath,
      '--key-file',
      fixture.keyPath,
      '--data-dir',
      target,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(migrated.status, 0, migrated.stderr);
  assert.equal(sha256File(fixture.dbPath), sourceShaBefore, '迁移源库 SHA 不应变化');

  fs.copyFileSync(fixture.keyPath, path.join(target, 'secret.key'));
  fs.chmodSync(path.join(target, 'secret.key'), 0o600);
  const { db, dataDir } = initDb({ dataDir: target });
  try {
    assertBaselineShape(db);
    const cipher = settingValue(db, 'ai_api_key') as string;
    assert.equal(decryptCiphertext(fixture.key, cipher), 'fixture-ai-api-key-sentinel');

    const auditRows = db.prepare('SELECT action, username FROM audit_logs ORDER BY id').all();
    assert.ok(auditRows.length >= 2);
    assert.equal(
      auditRows.some((row) => row.action === 'auth.login'),
      true,
    );

    assert.equal(countOf(db, 'access_logs'), 0);
    assert.equal(countOf(db, 'holiday_cache'), 0);
    assert.equal(countOf(db, 'holiday_fetch_state'), 0);

    const app = (await buildApp({ db, dataDir })) as InjectedApp;
    try {
      const holidays = await app.inject({ method: 'GET', url: '/api/v1/settings/ai-holidays' });
      assert.equal(holidays.statusCode, 401, '迁移夹具没有可登录 password_hash，读接口需登录');
      const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me' });
      assert.equal(me.statusCode, 200);
      assert.equal(JSON.parse(me.payload).data.initialized, false);
    } finally {
      if (app.close) await app.close();
    }
  } finally {
    db.close();
  }
});

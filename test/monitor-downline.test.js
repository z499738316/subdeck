/*
 * 旧「接入与状态」下线回归：旧 API/状态页 404、后台不再注册家庭探测任务、
 * 旧表与历史数据在重启后行数与内容不变，且新服务监控不读写 family_* 表。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-monitor-downline-'));
const RECENT = new Date(Date.now() - 86400_000).toISOString();
let world = null;

async function start() {
  const instance = await startSyntheticInstance({
    preload: false,
    silent: true,
    dataDir,
    cleanup: false,
  });
  await instance.login();
  return instance;
}

function seedLegacyRows(dbPath) {
  const db = new Database(dbPath);
  try {
    db.exec('BEGIN');
    db.prepare(
      `INSERT INTO family_services
        (name, group_name, url_cipher, url_host, allow_private, enabled, interval_seconds, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 1, 300, ?, ?)`,
    ).run('下线前服务', '旧分组', 'v1.fixture', 'legacy.example.test', '2026-01-01', '2026-01-01');
    const serviceId = db
      .prepare('SELECT id FROM family_services ORDER BY id DESC LIMIT 1')
      .get().id;
    db.prepare(
      `INSERT INTO family_service_checks (service_id, status, http_status, elapsed_ms, error_code, checked_at)
       VALUES (?, 'online', 200, 12, '', ?)`,
    ).run(serviceId, RECENT);
    db.prepare(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('family_probe_enabled', '1')",
    ).run();
    db.prepare(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('family_status_page_slug', 'legacy')",
    ).run();
    db.prepare(
      `INSERT INTO access_logs (created_at, kind, target_type, slug, method, path, status, detail)
       VALUES (?, 'family', 'family_status', 'legacy', 'GET', '/status/legacy', 200, '{}')`,
    ).run(RECENT);
    db.prepare(
      `INSERT INTO audit_logs (created_at, action, target_type, target_name, detail)
       VALUES (?, 'family.service.create', 'family_service', '下线前服务', '{}')`,
    ).run(RECENT);
    db.exec('COMMIT');
  } finally {
    db.close();
  }
}

function counts(dbPath) {
  const db = new Database(dbPath, { readOnly: true });
  try {
    const count = (table) => db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
    const settings = db
      .prepare("SELECT key, value FROM settings WHERE key LIKE 'family_%' ORDER BY key")
      .all();
    const row = {
      ...db.prepare('SELECT name, group_name, url_host FROM family_services ORDER BY id').get(),
    };
    const check = {
      ...db
        .prepare('SELECT status, http_status, elapsed_ms FROM family_service_checks ORDER BY id')
        .get(),
    };
    return {
      services: count('family_services'),
      checks: count('family_service_checks'),
      access: db.prepare("SELECT COUNT(*) AS c FROM access_logs WHERE kind = 'family'").get().c,
      audit: db
        .prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE target_type = 'family_service'")
        .get().c,
      settings: settings.map((item) => `${item.key}=${item.value}`),
      row,
      check,
      integrity: db.prepare('PRAGMA integrity_check').get().integrity_check,
    };
  } finally {
    db.close();
  }
}

test.after(() => {
  try {
    world?.dispose();
  } catch {
    /* ignore */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('旧入口一律 404，旧数据重启后保留且新代码不读写 family_*', async () => {
  world = await start();
  seedLegacyRows(world.dbPath);
  const before = counts(world.dbPath);

  const cases = [
    ['GET', '/api/family/services'],
    ['POST', '/api/family/services'],
    ['PUT', '/api/family/status-page'],
    ['GET', '/api/clients/status'],
    ['PUT', '/api/clients/labels'],
    ['POST', '/api/clients/guide/copy'],
  ];
  for (const [method, pathname] of cases) {
    for (const auth of [true, false]) {
      const res = await world.request(pathname, {
        method,
        auth,
        body: method === 'GET' ? undefined : {},
      });
      assert.equal(res.status, 404, `${method} ${pathname} auth=${auth}`);
      assert.deepEqual(res.body, { error: { message: '接口不存在' } });
    }
  }
  for (const pathname of ['/status/legacy', '/status/legacy?token=wrong', '/deck/status/legacy']) {
    for (const method of ['GET', 'HEAD']) {
      const res = await world.request(pathname, { method, auth: false });
      assert.equal(res.status, 404, `${method} ${pathname}`);
      assert.equal(res.headers['cache-control'], 'no-store');
      assert.equal(res.headers.etag, undefined, `${pathname} 无 ETag`);
    }
  }
  const conditional = await world.request('/status/legacy', {
    auth: false,
    headers: { 'if-none-match': '"x"' },
  });
  assert.equal(conditional.status, 404, '条件请求不得 304');

  world.dispose();
  world = await start();
  const after = counts(world.dbPath);
  assert.deepEqual(after, before, '旧表/设置/访问/审计行与值必须保持不变');
  assert.equal(after.integrity, 'ok');
  assert.deepEqual(after.row, {
    name: '下线前服务',
    group_name: '旧分组',
    url_host: 'legacy.example.test',
  });

  const serverSource = fs.readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.doesNotMatch(serverSource, /family|clients/i, 'server.js 不得再装配家庭/客户端模块');
  const tasksSource = fs.readFileSync(
    new URL('../src/infra/background-tasks.js', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(tasksSource, /FamilyChecks/, '后台不得再注册家庭探测任务');
});

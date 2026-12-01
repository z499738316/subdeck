// 发布/升级迁移清空内容快照（AC-08）：覆盖「已有 publish marker」的存量库，
// 独立 marker 只清一次；普通重启不清空；有行时先备份。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const BOOT_SCRIPT = `
const { db } = await import('./src/db.js');
const rows = db.prepare('SELECT COUNT(*) AS n FROM subscription_content_cache').get().n;
const marker = db.prepare("SELECT value FROM settings WHERE key = ?").get('subscription_content_cache_clear_v1');
process.stdout.write('SCF_BOOT=' + JSON.stringify({ rows: Number(rows), marker: marker?.value || '' }) + '\\n');
db.close();
`;

function boot(dataDir) {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', BOOT_SCRIPT], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dataDir, SUBSTORE_EMBEDDED: 'false' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const line = String(result.stdout)
    .split('\n')
    .find((entry) => entry.startsWith('SCF_BOOT='));
  assert.ok(line, `子进程缺少 SCF_BOOT 输出：${result.stdout}`);
  return JSON.parse(line.slice('SCF_BOOT='.length));
}

function createLegacyDb(dataDir, { rows = 0 } = {}) {
  // 先按当前版本初始化 schema/marker（等价于该功能上线前的库），再删掉本功能的
  // 独立清空 marker 并写入快照行：模拟「publish marker 已存在、内容快照未清空」的
  // 存量库。publish marker 保持存在，禁止用删它来伪造老路径。
  boot(dataDir);
  const dbPath = path.join(dataDir, 'subdeck.db');
  const db = new Database(dbPath);
  const now = new Date().toISOString();
  try {
    db.prepare(
      `INSERT INTO aggregates
         (id, slug, name, kind, collection, rule_ids, rule_policies, options, config,
          access_token, enabled, hidden, revision, created_at, updated_at)
       VALUES (1, 'scf-migration', 'scf-migration', 'substore', '', '[]', '{}', '{}',
               '{"subscriptions":["scf-sub-a"]}', NULL, 1, 0, 1, ?, ?)`,
    ).run(now, now);
    db.prepare('DELETE FROM settings WHERE key = ?').run('subscription_content_cache_clear_v1');
    if (rows > 0) {
      const insert = db.prepare(
        `INSERT INTO subscription_content_cache
           (aggregate_id, format_id, signature, content, cached_at, last_error, last_failed_at)
         VALUES (1, ?, ?, ?, ?, '旧错误', ?)`,
      );
      insert.run(
        'mihomo',
        'a'.repeat(40),
        'proxies:\n- name: scf-old\n',
        '2026-11-01T00:00:00.000Z',
        '2026-11-01T00:00:00.000Z',
      );
      insert.run(
        'shadowrocket',
        'b'.repeat(40),
        'c2Mtb2xkCg==',
        '2026-11-01T00:00:00.000Z',
        '2026-11-01T00:00:00.000Z',
      );
    }
    const publishMarker = db
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get('publish_conversion_v1');
    assert.ok(publishMarker, '前提：publish marker 已存在');
  } finally {
    db.close();
  }
  return dbPath;
}

function backupFiles(dataDir) {
  return fs.readdirSync(dataDir).filter((name) => name.startsWith('subdeck.db.bak-content-cache-'));
}

test('AC-08：已有 publish marker 的存量库升级后整表清空一次，普通重启不清空', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-scf-migration-'));
  try {
    const dbPath = createLegacyDb(dataDir, { rows: 2 });
    const first = boot(dataDir);
    assert.equal(first.rows, 0, '升级后快照表清空');
    assert.ok(first.marker, '写入独立 marker');
    assert.equal(backupFiles(dataDir).length, 1, '有行时清理前备份');

    const db = new Database(dbPath);
    try {
      db.prepare(
        `INSERT INTO subscription_content_cache
           (aggregate_id, format_id, signature, content, cached_at)
         VALUES (1, 'mihomo', ?, 'proxies: []\n', ?)`,
      ).run('c'.repeat(40), new Date().toISOString());
    } finally {
      db.close();
    }
    const second = boot(dataDir);
    assert.equal(second.rows, 1, '普通重启不清空已有快照');
    assert.equal(backupFiles(dataDir).length, 1, '不清空时不新增备份');
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('AC-08：空表升级只写 marker，不产生备份；重复启动幂等', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-scf-migration-empty-'));
  try {
    createLegacyDb(dataDir, { rows: 0 });
    const first = boot(dataDir);
    assert.equal(first.rows, 0);
    assert.ok(first.marker);
    assert.equal(backupFiles(dataDir).length, 0, '空表不备份');
    const second = boot(dataDir);
    assert.deepEqual(second, first, '重复启动幂等');
    assert.equal(backupFiles(dataDir).length, 0);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

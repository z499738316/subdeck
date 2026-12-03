/*
 * 2.9.0 hosts 自动升级列迁移（AC-01 / AC-11 / D-01）：
 * 用 2.8.3 结构（无新列）的合成库启动新版本两次，断言幂等、旧行保留、新列默认值，
 * 并模拟旧 2.8.3 代码的显式列插入仍可用。临时 DATA_DIR，不碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Database } from 'node:sqlite';
import { HOST_NAME_PREFIX, startHostsWorld } from './helpers/monitor-hosts-world.js';

const LEGACY_HOSTS_DDL = `
  CREATE TABLE hosts (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT NOT NULL,
    name_key          TEXT NOT NULL UNIQUE,
    group_name        TEXT NOT NULL DEFAULT '',
    token_cipher      TEXT NOT NULL,
    token_hash        TEXT NOT NULL UNIQUE,
    token_hint        TEXT NOT NULL DEFAULT '',
    expires_at        TEXT,
    tags              TEXT NOT NULL DEFAULT '[]',
    last_seen_at      TEXT,
    last_seen_ms      INTEGER NOT NULL DEFAULT 0,
    last_ts           INTEGER NOT NULL DEFAULT 0,
    last_sample_json  TEXT NOT NULL DEFAULT '',
    last_agent_version TEXT NOT NULL DEFAULT '',
    last_rotated_at   TEXT,
    created_at        TEXT NOT NULL,
    updated_at        TEXT NOT NULL
  );
`;

function createLegacyDatabase(dataDir) {
  const db = new Database(path.join(dataDir, 'subdeck.db'));
  try {
    db.exec(LEGACY_HOSTS_DDL);
    db.prepare(
      `INSERT INTO hosts
         (name, name_key, group_name, token_cipher, token_hash, token_hint,
          expires_at, tags, created_at, updated_at)
       VALUES (?, ?, 'legacy', 'cipher', 'hash', 'hk_••••legacy', '2027-01-01',
               '["旧机"]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    ).run(`${HOST_NAME_PREFIX}legacy`, `${HOST_NAME_PREFIX}legacy`);
  } finally {
    db.close();
  }
}

function hostColumns(world) {
  return world
    .query('PRAGMA table_info(hosts)')
    .map((row) => row.name)
    .sort();
}

async function assertFirstBootMigrated(first) {
  const columns = hostColumns(first);
  for (const column of [
    'auto_update',
    'last_upgrade_status',
    'last_upgrade_from',
    'last_upgrade_to',
    'last_upgrade_error',
    'last_upgrade_at',
  ]) {
    assert.ok(columns.includes(column), `缺少列 ${column}`);
  }
  const legacyRow = first.get('SELECT * FROM hosts WHERE name_key = ?', [
    `${HOST_NAME_PREFIX}legacy`,
  ]);
  assert.deepEqual(
    {
      auto_update: legacyRow.auto_update,
      last_upgrade_status: legacyRow.last_upgrade_status,
      last_upgrade_from: legacyRow.last_upgrade_from,
      last_upgrade_to: legacyRow.last_upgrade_to,
      last_upgrade_error: legacyRow.last_upgrade_error,
      last_upgrade_at: legacyRow.last_upgrade_at,
    },
    {
      auto_update: 0,
      last_upgrade_status: '',
      last_upgrade_from: '',
      last_upgrade_to: '',
      last_upgrade_error: '',
      last_upgrade_at: '',
    },
  );
  assert.equal(legacyRow.group_name, 'legacy');
  assert.equal(legacyRow.expires_at, '2027-01-01');
  assert.equal(legacyRow.tags, '["旧机"]');

  const list = await first.request('/api/hosts');
  assert.equal(list.status, 200);
  const item = list.body.hosts.find((entry) => entry.name === `${HOST_NAME_PREFIX}legacy`);
  assert.equal(item.autoUpdate, false);
  assert.equal(item.lastUpgrade, null);
}

function assertOldCodeInsertStillWorks(first) {
  // 模拟旧 2.8.3 代码的显式列插入：新列有默认值，不要求提供。
  first.run(
    `INSERT INTO hosts
       (name, name_key, group_name, token_cipher, token_hash, token_hint, created_at, updated_at)
     VALUES (?, ?, '', 'cipher2', 'hash2', 'hk_••••old2', '2026-01-02T00:00:00.000Z',
             '2026-01-02T00:00:00.000Z')`,
    [`${HOST_NAME_PREFIX}legacy2`, `${HOST_NAME_PREFIX}legacy2`],
  );
  const inserted = first.get('SELECT auto_update FROM hosts WHERE name_key = ?', [
    `${HOST_NAME_PREFIX}legacy2`,
  ]);
  assert.equal(inserted.auto_update, 0);
}

test('2.8.3 结构库迁移：补列默认 0/空、旧行保留、重复启动幂等、旧代码插入可用', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-migrate-'));
  createLegacyDatabase(dataDir);
  let first;
  let second;
  try {
    first = await startHostsWorld({ providedDataDir: dataDir });
    await assertFirstBootMigrated(first);
    assertOldCodeInsertStillWorks(first);
    const countBefore = first.get('SELECT COUNT(*) AS count FROM hosts').count;
    const columnsBefore = hostColumns(first);
    await first.stop();

    second = await startHostsWorld({ providedDataDir: dataDir });
    assert.deepEqual(hostColumns(second), columnsBefore, '重复启动不得重复加列');
    assert.equal(second.get('SELECT COUNT(*) AS count FROM hosts').count, countBefore);
    assert.equal(
      second.get('SELECT auto_update FROM hosts WHERE name_key = ?', [`${HOST_NAME_PREFIX}legacy`])
        .auto_update,
      0,
    );
  } finally {
    if (first) await first.stop();
    if (second) await second.dispose();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

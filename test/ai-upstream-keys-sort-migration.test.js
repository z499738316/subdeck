/*
 * ai_upstream_keys.sort 迁移（P1a 第二轮）：旧库升级幂等加列、仅首次按 id 回填、
 * 二次启动不重置、新行追加 MAX(sort)+1。用预置旧表结构的临时 DATA_DIR，
 * 不触碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-upstream-sort-migration-'));

// 模拟 1.30–2.5.14 旧库：ai_upstream_keys 没有 sort 列，且已有 3 条额外密钥。
const legacy = new Database(path.join(dataDir, 'subdeck.db'));
legacy.exec(`
  CREATE TABLE ai_upstream_keys (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id     INTEGER NOT NULL,
    name            TEXT NOT NULL,
    key_cipher      TEXT NOT NULL,
    key_prefix      TEXT NOT NULL DEFAULT '',
    enabled         INTEGER NOT NULL DEFAULT 1,
    weight          INTEGER NOT NULL DEFAULT 10,
    created_at      TEXT NOT NULL,
    last_used_at    TEXT,
    cooldown_until  TEXT,
    failure_count   INTEGER NOT NULL DEFAULT 0,
    last_error_code TEXT NOT NULL DEFAULT ''
  );
`);
for (const name of ['legacy-a', 'legacy-b', 'legacy-c']) {
  legacy
    .prepare(
      'INSERT INTO ai_upstream_keys (resource_id, name, key_cipher, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(7, name, `cipher-${name}`, '2026-01-01T00:00:00.000Z');
}
legacy.close();

process.env.DATA_DIR = dataDir;

const { db, insertResource } = await import('../src/db.js');
const { createUpstreamKey, listUpstreamKeys } =
  await import('../src/modules/ai-gateway/upstream-keys.js');
const { run_ensureAiUpstreamKeysSortColumn } =
  await import('../src/db/migrations/schema-ai-updates.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function legacyRows() {
  return db
    .prepare('SELECT id, name, sort FROM ai_upstream_keys WHERE resource_id = 7 ORDER BY id ASC')
    .all()
    .map((row) => [Number(row.id), row.name, Number(row.sort)]);
}

test('旧库升级：首次启动补 sort 列、按 id 回填、建 (resource_id, sort, id) 索引', () => {
  const columns = db
    .prepare('PRAGMA table_info(ai_upstream_keys)')
    .all()
    .map((column) => column.name);
  assert.ok(columns.includes('sort'), '缺少 sort 列');
  assert.deepEqual(
    legacyRows().map(([id, , sort]) => [id, sort]),
    [
      [1, 1],
      [2, 2],
      [3, 3],
    ],
    '仅首次按 id ASC 回填 sort=id',
  );
  const indexes = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'ai_upstream_keys'",
    )
    .all()
    .map((row) => row.name);
  assert.ok(indexes.includes('idx_ai_upstream_keys_resource_sort'), JSON.stringify(indexes));
  const indexColumns = db
    .prepare('PRAGMA index_xinfo(idx_ai_upstream_keys_resource_sort)')
    .all()
    .filter((row) => Number(row.key) === 1)
    .map((row) => row.name);
  assert.deepEqual(indexColumns, ['resource_id', 'sort', 'id']);
});

test('二次启动/重复迁移：用户排序不被重置', () => {
  db.prepare('UPDATE ai_upstream_keys SET sort = ? WHERE id = ?').run(9, 1);
  db.prepare('UPDATE ai_upstream_keys SET sort = ? WHERE id = ?').run(8, 2);
  db.prepare('UPDATE ai_upstream_keys SET sort = ? WHERE id = ?').run(7, 3);
  run_ensureAiUpstreamKeysSortColumn();
  run_ensureAiUpstreamKeysSortColumn();
  assert.deepEqual(
    legacyRows().map(([, name, sort]) => [name, sort]),
    [
      ['legacy-a', 9],
      ['legacy-b', 8],
      ['legacy-c', 7],
    ],
  );
});

test('新行追加：sort = 该资源当前 MAX(sort)+1；空资源从 0 开始', () => {
  const model = insertResource({
    slug: 'sort-migration-model',
    name: '排序迁移模型',
    kind: 'ai_model',
    behavior: '',
    format: '',
    interval: 0,
    description: '',
    content: '',
    enabled: true,
    ai: {
      protocol: 'anthropic',
      baseUrl: 'https://api.example.test',
      model: 'sort-model',
      auth: 'bearer',
    },
  });
  const first = createUpstreamKey(model.id, { name: 'new-a', key: 'sk-new-a-0001' });
  const second = createUpstreamKey(model.id, { name: 'new-b', key: 'sk-new-b-0001' });
  const third = createUpstreamKey(model.id, { name: 'new-c', key: 'sk-new-c-0001' });
  assert.deepEqual([first.sort, second.sort, third.sort], [0, 1, 2]);
  assert.deepEqual(
    listUpstreamKeys(model.id).items.map((item) => [item.name, item.sort]),
    [
      ['new-a', 0],
      ['new-b', 1],
      ['new-c', 2],
    ],
  );
  // 旧资源 7 的 sort 保持迁移后用户值，不因新资源追加而变化。
  assert.deepEqual(
    legacyRows().map(([, name, sort]) => [name, sort]),
    [
      ['legacy-a', 9],
      ['legacy-b', 8],
      ['legacy-c', 7],
    ],
  );
});

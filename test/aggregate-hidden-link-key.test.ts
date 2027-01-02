/* 隐藏订阅/隐藏链接默认访问密钥写入、轮换、清空与重复摘要复用。 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { decryptCiphertext, encryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { createB3bCrypto } from '../src/modules/b3b/crypto.js';
import { syncHiddenAggregateAccessKey } from '../src/modules/b3b/aggregates/access-keys/default-key.js';

const NOW = '2026-01-02T03:04:05.000Z';
type Db = ReturnType<typeof initDb>['db'];

function setup(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-hidden-key-'));
  fs.chmodSync(dir, 0o700);
  const key = generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    try {
      db.close();
    } catch {
      /* 已关闭 */
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, key, crypto: createB3bCrypto(path.join(dir, 'secret.key')) };
}

function insertHiddenAggregate(db: Db, slug: string, subscription: string): number {
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, rule_ids, rule_policies, options, config,
         enabled, hidden, revision, created_at, updated_at)
       VALUES (?, ?, 'substore', '[]', '{}', '{}', ?, 1, 1, 1, ?, ?)`,
    )
    .run(slug, `Hidden ${slug}`, JSON.stringify({ subscriptions: [subscription] }), NOW, NOW);
  return Number(result.lastInsertRowid);
}

function hiddenKeyRows(db: Db, aggregateId: number) {
  return db
    .prepare(
      'SELECT id, name, key_cipher, enabled FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY id',
    )
    .all(aggregateId) as Array<{ id: number; name: string; key_cipher: string; enabled: number }>;
}

test('隐藏链接密钥写入/轮换/清空：始终只保留一条默认密钥', (t) => {
  const { db, key, crypto } = setup(t);
  const id = insertHiddenAggregate(db, 'hidden-rotate-1', 'sub-a');
  syncHiddenAggregateAccessKey(db, crypto, id, 'hidden-token-alpha-0001', NOW);
  let rows = hiddenKeyRows(db, id);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].name, '默认密钥');
  assert.equal(decryptCiphertext(key, rows[0].key_cipher), 'hidden-token-alpha-0001');

  syncHiddenAggregateAccessKey(db, crypto, id, 'hidden-token-beta-0002', NOW);
  rows = hiddenKeyRows(db, id);
  assert.equal(rows.length, 1);
  assert.equal(decryptCiphertext(key, rows[0].key_cipher), 'hidden-token-beta-0002');

  syncHiddenAggregateAccessKey(db, crypto, id, '', NOW);
  assert.equal(hiddenKeyRows(db, id).length, 0, '清空令牌删除默认密钥');
});

test('隐藏链接轮换到重复摘要停用行：复用并恢复启用、删除旧默认行', (t) => {
  const { db, key, crypto } = setup(t);
  const id = insertHiddenAggregate(db, 'hidden-rotate-2', 'sub-b');
  const duplicateToken = 'hidden-token-dup-0003';
  db.prepare(
    `INSERT INTO aggregate_access_keys
      (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled,
       last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
       created_at, updated_at)
     VALUES (?, '自定义', '', ?, '****0003', ?, 0, NULL, 0, 0, NULL, NULL, NULL, ?, ?)`,
  ).run(
    id,
    encryptCiphertext(key, duplicateToken),
    createHmac('sha256', key).update(duplicateToken).digest('hex'),
    NOW,
    NOW,
  );
  syncHiddenAggregateAccessKey(db, crypto, id, 'hidden-token-old-0004', NOW);
  syncHiddenAggregateAccessKey(db, crypto, id, duplicateToken, NOW);
  const rows = hiddenKeyRows(db, id);
  assert.equal(rows.length, 1, '删除旧默认行并复用同摘要行');
  assert.equal(rows[0].name, '自定义');
  assert.equal(rows[0].enabled, 1, '重复摘要停用行恢复启用');
  assert.equal(decryptCiphertext(key, rows[0].key_cipher), duplicateToken);
});

test('隐藏链接密钥轮换后重启仍可用', (t) => {
  const { db, key, crypto } = setup(t);
  const id = insertHiddenAggregate(db, 'hidden-rotate-3', 'sub-c');
  syncHiddenAggregateAccessKey(db, crypto, id, 'hidden-token-restart-0005', NOW);
  const row = db
    .prepare(
      `SELECT k.key_cipher FROM aggregates a
         JOIN aggregate_access_keys k ON k.aggregate_id = a.id
        WHERE a.slug = 'hidden-rotate-3' AND k.enabled = 1`,
    )
    .get() as { key_cipher?: string } | undefined;
  assert.ok(row?.key_cipher);
  assert.equal(decryptCiphertext(key, row.key_cipher), 'hidden-token-restart-0005');
});

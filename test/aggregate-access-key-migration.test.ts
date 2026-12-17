// 4.5.0 → 4.6.0 聚合访问密钥迁移：默认密钥、幂等、隐藏订阅跳过、失败回退旧列。
// 只使用临时 DATA_DIR；先用手工 001+002 迁移目录造出 4.5 状态库。
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { applyMigrations } from '../src/platform/migrations/runner.js';
import { decryptCiphertext, encryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
import { createB3bCrypto } from '../src/modules/b3b/crypto.js';
import { syncHiddenAggregateAccessKey } from '../src/modules/b3b/aggregates/access-keys/migrate.js';
import { buildApp } from '../src/composition/fastify-app.js';
import { setupAdmin } from './helpers/b3b-app.ts';

const MIGRATIONS_DIR = path.resolve(import.meta.dirname, '..', 'dist/src/platform/migrations/sql');
const NOW = '2026-01-02T03:04:05.000Z';

type Db = ReturnType<typeof initDb>['db'];
type Tokens = {
  rules: string;
  file: string;
  ai: string;
  tvbox: string;
  book: string;
  profile: string;
  sub: string;
};
type AggregateRow = { id: number; access_keys_migrated: number; access_token: string | null };
type KeyRow = {
  id: number;
  key_cipher: string;
  name: string;
  is_legacy: number;
  enabled: number;
};
type HttpResult = { statusCode: number; payload: string };
type InjectOptions = { method: string; url: string; headers?: Record<string, string> };
type AppWithInject = Awaited<ReturnType<typeof buildApp>> & {
  inject: (options: InjectOptions) => Promise<HttpResult>;
};
type AggregateListItem = { slug: string; id: number; keyCount: number; enabledKeyCount: number };

function tempDir(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ak-migration-'));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function legacyMigrationsDir(t: TestContext) {
  const dir = tempDir(t);
  for (const name of ['001_baseline_3_0.sql', '002_monitoring_alerts.sql']) {
    fs.copyFileSync(path.join(MIGRATIONS_DIR, name), path.join(dir, name));
  }
  return dir;
}

function insertAggregate(db: Db, row: Record<string, string | number | null>) {
  const keys = Object.keys(row);
  db.prepare(
    `INSERT INTO aggregates (${keys.map((key) => `"${key}"`).join(', ')})
     VALUES (${keys.map(() => '?').join(', ')})`,
  ).run(...keys.map((key) => row[key]));
}

const TOKENS = Object.freeze({
  rules: 'legacy-rules-token-0001',
  file: 'legacy-file-token-0002',
  ai: 'legacy-ai-token-0003',
  tvbox: 'legacy-tvbox-token-0004',
  book: 'legacy-book-token-0005',
  profile: 'legacy-profile-token-0006',
  sub: 'legacy-sub-token-0007',
});

function legacyRows(tokens: Tokens, ruleId: number): Array<Record<string, string | number | null>> {
  return [
    {
      slug: 'legacy-rules',
      name: 'Legacy Rules',
      kind: 'rules',
      access_token: tokens.rules,
      rule_ids: JSON.stringify([ruleId]),
    },
    { slug: 'legacy-file', name: 'Legacy File', kind: 'file', access_token: tokens.file },
    { slug: 'legacy-ai', name: 'Legacy AI', kind: 'ai', access_token: tokens.ai },
    { slug: 'legacy-tvbox', name: 'Legacy TVBox', kind: 'tvbox', access_token: tokens.tvbox },
    { slug: 'legacy-book', name: 'Legacy Book', kind: 'book_source', access_token: tokens.book },
    {
      slug: 'legacy-profile',
      name: 'Legacy Profile',
      kind: 'profile',
      access_token: tokens.profile,
    },
    { slug: 'legacy-sub', name: 'Legacy Sub', kind: 'substore', access_token: tokens.sub },
    { slug: 'legacy-open', name: 'Legacy Open', kind: 'file', access_token: null },
    {
      slug: 'legacy-hidden',
      name: 'Legacy Hidden',
      kind: 'substore',
      access_token: 'legacy-hidden-token-0008',
      hidden: 1,
      config: JSON.stringify({ subscriptions: ['legacy-sub'] }),
    },
  ];
}

function seedRuleResource(db: Db) {
  const result = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, content, enabled, revision, rule_type, behavior, format, created_at, updated_at)
       VALUES ('legacy-rule-resource', 'Legacy Rule Resource', 'rules', 'DOMAIN-SUFFIX,legacy.example,PROXY\n', 1, 1, 'proxy', 'classical', 'text', ?, ?)`,
    )
    .run(NOW, NOW);
  return Number(result.lastInsertRowid);
}

function insertLegacyRows(db: Db, rows: Array<Record<string, string | number | null>>) {
  for (const row of rows) {
    insertAggregate(db, {
      collection: '',
      rule_ids: '[]',
      rule_policies: '{}',
      options: '{}',
      config: '{}',
      enabled: 1,
      revision: 1,
      expires_at: null,
      created_at: NOW,
      updated_at: NOW,
      hidden: 0,
      ...row,
    });
  }
}

function seedLegacy(t: TestContext, { withKey }: { withKey: boolean }) {
  const dataDir = tempDir(t);
  applyMigrations({
    databasePath: path.join(dataDir, 'subdeck.db'),
    migrationsDir: legacyMigrationsDir(t),
  });
  const { db } = initDb({ dataDir });
  seedRuleResource(db);
  insertLegacyRows(db, legacyRows(TOKENS, 1));
  db.close();
  if (withKey) generateSecretKey(path.join(dataDir, 'secret.key'));
  return { dataDir, tokens: TOKENS };
}

async function openApp(dataDir: string) {
  const { db } = initDb({ dataDir });
  const app = (await buildApp({ db, dataDir })) as AppWithInject;
  return {
    app,
    db,
    async close() {
      await app.close?.();
      db.close();
    },
  };
}

function listItem(bySlug: Map<string, AggregateListItem>, slug: string): AggregateListItem {
  const item = bySlug.get(slug);
  assert.ok(item);
  return item;
}

function keyRows(db: Db, aggregateId: number) {
  return db
    .prepare(
      'SELECT * FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY is_legacy DESC, created_at ASC, id ASC',
    )
    .all(Number(aggregateId)) as KeyRow[];
}

function aggregateRow(db: Db, slug: string) {
  return db.prepare('SELECT * FROM aggregates WHERE slug = ?').get(slug) as AggregateRow;
}

function assertMigratedDefaults(db: Db, dataDir: string, tokens: Tokens) {
  const secretKey = fs.readFileSync(path.join(dataDir, 'secret.key'));
  for (const [slug, token] of [
    ['legacy-rules', tokens.rules],
    ['legacy-file', tokens.file],
    ['legacy-ai', tokens.ai],
    ['legacy-tvbox', tokens.tvbox],
    ['legacy-book', tokens.book],
    ['legacy-profile', tokens.profile],
    ['legacy-sub', tokens.sub],
  ]) {
    const aggregate = aggregateRow(db, slug);
    assert.equal(aggregate.access_keys_migrated, 1, slug);
    const rows = keyRows(db, aggregate.id);
    assert.equal(rows.length, 1, slug);
    assert.equal(rows[0].name, '默认密钥');
    assert.equal(rows[0].is_legacy, 1);
    assert.equal(rows[0].enabled, 1);
    assert.equal(decryptCiphertext(secretKey, rows[0].key_cipher), token);
    assert.equal(aggregate.access_token, null, '迁移成功后旧列明文清空为 NULL');
  }
  const open = aggregateRow(db, 'legacy-open');
  assert.equal(open.access_keys_migrated, 1);
  assert.equal(keyRows(db, open.id).length, 0);
  const hidden = aggregateRow(db, 'legacy-hidden');
  assert.equal(hidden.access_keys_migrated, 1, '隐藏订阅/隐藏链接同样迁入访问密钥表');
  const hiddenRows = keyRows(db, hidden.id);
  assert.equal(hiddenRows.length, 1);
  assert.equal(hiddenRows[0].name, '默认密钥');
  assert.equal(hiddenRows[0].is_legacy, 1);
  assert.equal(decryptCiphertext(secretKey, hiddenRows[0].key_cipher), 'legacy-hidden-token-0008');
  assert.equal(hidden.access_token, null, '隐藏链接迁移后旧列同步清空');
  assert.equal(
    Number(
      (
        db.prepare('SELECT COUNT(*) AS n FROM aggregates WHERE access_token IS NOT NULL').get() as {
          n: number;
        }
      ).n,
    ),
    0,
    '迁移后库内无旧列明文令牌',
  );
}

function snapshotKeys(db: Db) {
  return db
    .prepare('SELECT id, key_cipher, name, is_legacy FROM aggregate_access_keys ORDER BY id')
    .all();
}

async function assertLegacyPublicLinks(app: AppWithInject, tokens: Tokens) {
  const rulesPath = `/rules/proxy/legacy-rules?token=${tokens.rules}`;
  assert.equal((await app.inject({ method: 'GET', url: rulesPath })).statusCode, 200);
  assert.equal(
    (await app.inject({ method: 'GET', url: '/rules/proxy/legacy-rules' })).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ method: 'GET', url: `/ai/legacy-ai/v1/models?token=${tokens.ai}` }))
      .statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ method: 'GET', url: '/ai/legacy-ai/v1/models' })).statusCode,
    401,
  );
  return rulesPath;
}

test('M-01 全部公开聚合（含隐藏订阅）迁移为默认密钥；空令牌只标完成', async (t) => {
  const { dataDir, tokens } = seedLegacy(t, { withKey: true });
  const first = await openApp(dataDir);
  try {
    const { db } = initDb({ dataDir });
    try {
      assertMigratedDefaults(db, dataDir, tokens);
    } finally {
      db.close();
    }
    await assertLegacyPublicLinks(first.app, tokens);
  } finally {
    await first.close();
  }
});

test('M-01b 重复启动幂等：密钥行 id/值/顺序不变且旧链接仍可用', async (t) => {
  const { dataDir, tokens } = seedLegacy(t, { withKey: true });
  const first = await openApp(dataDir);
  let before;
  try {
    const { db } = initDb({ dataDir });
    try {
      assertMigratedDefaults(db, dataDir, tokens);
      before = snapshotKeys(db);
    } finally {
      db.close();
    }
  } finally {
    await first.close();
  }
  const second = await openApp(dataDir);
  try {
    const { db } = initDb({ dataDir });
    try {
      assert.deepEqual(snapshotKeys(db), before);
    } finally {
      db.close();
    }
    const rulesPath = `/rules/proxy/legacy-rules?token=${tokens.rules}`;
    assert.equal((await second.app.inject({ method: 'GET', url: rulesPath })).statusCode, 200);
  } finally {
    await second.close();
  }
});

test('M-02 迁移失败（缺 secret.key）不阻断启动、按零密钥 fail-closed，补 key 后重试成功', async (t) => {
  const { dataDir, tokens } = seedLegacy(t, { withKey: false });
  const rulesPath = `/rules/proxy/legacy-rules?token=${tokens.rules}`;
  const first = await openApp(dataDir);
  try {
    assert.equal(
      (await first.app.inject({ method: 'GET', url: rulesPath })).statusCode,
      404,
      '缺 key 未迁移按零密钥 fail-closed（不得旧列回退/匿名放行）',
    );
    const { db } = initDb({ dataDir });
    try {
      const aggregate = aggregateRow(db, 'legacy-rules');
      assert.equal(aggregate.access_keys_migrated, 0, '失败保持标记 0');
      assert.equal(aggregate.access_token, tokens.rules, '缺 key 失败保留旧列以便补 key 重试');
      assert.equal(keyRows(db, aggregate.id).length, 0, '不产生半条密钥');
    } finally {
      db.close();
    }
  } finally {
    await first.close();
  }

  generateSecretKey(path.join(dataDir, 'secret.key'));
  const second = await openApp(dataDir);
  try {
    const { db } = initDb({ dataDir });
    try {
      const aggregate = aggregateRow(db, 'legacy-rules');
      assert.equal(aggregate.access_keys_migrated, 1);
      assert.equal(aggregate.access_token, null, '补 key 重试迁移成功后清空旧列');
      assert.equal(keyRows(db, aggregate.id).length, 1);
    } finally {
      db.close();
    }
    assert.equal(
      (await second.app.inject({ method: 'GET', url: rulesPath })).statusCode,
      200,
      '重试后旧链接仍可用',
    );
  } finally {
    await second.close();
  }
});

test('M-03 列表只给掩码与计数；旧列不通过接口返回', async (t) => {
  const { dataDir, tokens } = seedLegacy(t, { withKey: true });
  const opened = await openApp(dataDir);
  try {
    const { cookie } = await setupAdmin(opened.app);
    const list = await opened.app.inject({
      method: 'GET',
      url: '/api/v1/aggregates',
      headers: { cookie },
    });
    assert.equal(list.statusCode, 200, list.payload);
    assert.equal(list.payload.includes(tokens.rules), false);
    assert.equal(list.payload.includes(tokens.ai), false);
    const body = JSON.parse(list.payload);
    const bySlug = new Map<string, AggregateListItem>(
      body.data.map((item: AggregateListItem) => [item.slug, item]),
    );
    assert.equal(listItem(bySlug, 'legacy-rules').keyCount, 1);
    assert.equal(listItem(bySlug, 'legacy-rules').enabledKeyCount, 1);
    assert.equal(listItem(bySlug, 'legacy-open').keyCount, 0);
    assert.equal(listItem(bySlug, 'legacy-open').enabledKeyCount, 0);

    const keys = await opened.app.inject({
      method: 'GET',
      url: `/api/v1/aggregates/${listItem(bySlug, 'legacy-rules').id}/keys`,
      headers: { cookie },
    });
    const keysBody = JSON.parse(keys.payload);
    assert.equal(keysBody.data.length, 1);
    assert.equal(keysBody.data[0].name, '默认密钥');
    assert.equal(keys.payload.includes(tokens.rules), false);
  } finally {
    await opened.close();
  }
});

test('M-04 重启清理已迁移行残留旧列明文：幂等、密钥行不变、旧链接仍可用', async (t) => {
  const { dataDir, tokens } = seedLegacy(t, { withKey: true });
  const first = await openApp(dataDir);
  try {
    const { db } = initDb({ dataDir });
    try {
      assert.equal(aggregateRow(db, 'legacy-rules').access_token, null);
      // 模拟旧版本代码迁移成功后再次写回的旧列镜像。
      db.prepare("UPDATE aggregates SET access_token = ? WHERE slug = 'legacy-rules'").run(
        tokens.rules,
      );
      assert.equal(aggregateRow(db, 'legacy-rules').access_token, tokens.rules);
    } finally {
      db.close();
    }
  } finally {
    await first.close();
  }
  const second = await openApp(dataDir);
  try {
    const { db } = initDb({ dataDir });
    let before;
    try {
      const rules = aggregateRow(db, 'legacy-rules');
      assert.equal(rules.access_token, null, '重启后清除已迁移行残留明文');
      assert.equal(
        Number(
          (
            db
              .prepare('SELECT COUNT(*) AS n FROM aggregates WHERE access_token IS NOT NULL')
              .get() as {
              n: number;
            }
          ).n,
        ),
        0,
      );
      assert.equal(keyRows(db, rules.id).length, 1);
      before = snapshotKeys(db);
    } finally {
      db.close();
    }
    const rulesPath = `/rules/proxy/legacy-rules?token=${tokens.rules}`;
    assert.equal((await second.app.inject({ method: 'GET', url: rulesPath })).statusCode, 200);
    const third = await openApp(dataDir);
    try {
      const { db } = initDb({ dataDir });
      try {
        assert.deepEqual(snapshotKeys(db), before, '重复启动不重复加密/改行');
        assert.equal(aggregateRow(db, 'legacy-rules').access_token, null);
      } finally {
        db.close();
      }
    } finally {
      await third.close();
    }
  } finally {
    await second.close();
  }
});

test('M-05 迁移 findByName 重名边界：已有同名默认密钥且摘要不同时保留旧令牌新名迁移', async (t) => {
  const { dataDir, tokens } = seedLegacy(t, { withKey: true });
  const key = fs.readFileSync(path.join(dataDir, 'secret.key'));
  const existingToken = 'existing-key-token-9999';
  const { db: seedDb } = initDb({ dataDir });
  try {
    const rules = aggregateRow(seedDb, 'legacy-rules');
    seedDb
      .prepare(
        `INSERT INTO aggregate_access_keys
          (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
           last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
           created_at, updated_at)
         VALUES (?, '默认密钥', '', ?, '****9999', ?, 1, 1, NULL, 0, 0, NULL, NULL, NULL, ?, ?)`,
      )
      .run(
        rules.id,
        encryptCiphertext(key, existingToken),
        createHmac('sha256', key).update(existingToken).digest('hex'),
        NOW,
        NOW,
      );
  } finally {
    seedDb.close();
  }
  const opened = await openApp(dataDir);
  try {
    const { db } = initDb({ dataDir });
    try {
      const rules = aggregateRow(db, 'legacy-rules');
      assert.equal(rules.access_keys_migrated, 1);
      assert.equal(rules.access_token, null);
      const rows = keyRows(db, rules.id);
      assert.equal(rows.length, 2, '保留既有同名密钥并新增旧令牌密钥行');
      const legacy = rows.find((row) => row.name === '默认密钥（旧）');
      assert.ok(legacy, '使用备用名称迁移旧令牌');
      assert.equal(decryptCiphertext(key, legacy.key_cipher), tokens.rules);
      const existing = rows.find((row) => row.name === '默认密钥');
      assert.ok(existing, '既有同名密钥不被覆盖');
      assert.equal(decryptCiphertext(key, existing.key_cipher), existingToken);
    } finally {
      db.close();
    }
    const rulesPath = `/rules/proxy/legacy-rules?token=${tokens.rules}`;
    assert.equal((await opened.app.inject({ method: 'GET', url: rulesPath })).statusCode, 200);
    const second = await openApp(dataDir);
    try {
      const { db } = initDb({ dataDir });
      try {
        assert.equal(keyRows(db, aggregateRow(db, 'legacy-rules').id).length, 2, '重复启动幂等');
      } finally {
        db.close();
      }
    } finally {
      await second.close();
    }
  } finally {
    await opened.close();
  }
});

function insertHiddenAggregateRow(
  db: Db,
  slug: string,
  subscription: string,
  token: string | null,
): number {
  const now = new Date(NOW).toISOString();
  const result = db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, rule_ids, rule_policies, options, config,
         access_token, access_keys_migrated, enabled, hidden, revision, created_at, updated_at)
       VALUES (?, ?, 'substore', '', '[]', '{}', '{}', ?, ?, 0, 1, 1, 1, ?, ?)`,
    )
    .run(
      slug,
      `Hidden ${slug}`,
      JSON.stringify({ subscriptions: [subscription] }),
      token,
      now,
      now,
    );
  return Number(result.lastInsertRowid);
}

function aggregateTokenState(db: Db, aggregateId: number) {
  return db
    .prepare('SELECT access_token, access_keys_migrated FROM aggregates WHERE id = ?')
    .get(aggregateId) as { access_token: string | null; access_keys_migrated: number };
}

function hiddenKeyRows(db: Db, aggregateId: number) {
  return db
    .prepare(
      'SELECT id, name, key_cipher, enabled FROM aggregate_access_keys WHERE aggregate_id = ? ORDER BY id',
    )
    .all(aggregateId) as Array<{
    id: number;
    name: string;
    key_cipher: string;
    enabled: number;
  }>;
}

test('M-06 隐藏链接写入/轮换/清空只写密钥表并清空旧列', (t) => {
  const dataDir = tempDir(t);
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const { db } = initDb({ dataDir });
  try {
    const key = fs.readFileSync(path.join(dataDir, 'secret.key'));
    const crypto = createB3bCrypto(path.join(dataDir, 'secret.key'));
    const now = new Date(NOW).toISOString();
    const id = insertHiddenAggregateRow(db, 'hidden-rotate-1', 'sub-a', 'legacy-hidden-token-1');
    syncHiddenAggregateAccessKey(db, crypto, id, 'hidden-token-alpha-0001', now);
    assert.equal(aggregateTokenState(db, id).access_token, null, '隐藏链接写入不得回写旧列明文');
    let keys = hiddenKeyRows(db, id);
    assert.equal(keys.length, 1);
    assert.equal(decryptCiphertext(key, keys[0].key_cipher), 'hidden-token-alpha-0001');
    syncHiddenAggregateAccessKey(db, crypto, id, 'hidden-token-beta-0002', now);
    assert.equal(aggregateTokenState(db, id).access_token, null);
    keys = hiddenKeyRows(db, id);
    assert.equal(keys.length, 1);
    assert.equal(decryptCiphertext(key, keys[0].key_cipher), 'hidden-token-beta-0002');
    syncHiddenAggregateAccessKey(db, crypto, id, '', now);
    const cleared = aggregateTokenState(db, id);
    assert.equal(cleared.access_token, null);
    assert.equal(cleared.access_keys_migrated, 1);
    assert.equal(hiddenKeyRows(db, id).length, 0, '清空令牌删除默认密钥');
  } finally {
    db.close();
  }
});

test('M-06b 隐藏链接轮换到重复摘要停用行：复用并恢复启用、删除旧默认行', (t) => {
  const dataDir = tempDir(t);
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const { db } = initDb({ dataDir });
  try {
    const key = fs.readFileSync(path.join(dataDir, 'secret.key'));
    const crypto = createB3bCrypto(path.join(dataDir, 'secret.key'));
    const now = new Date(NOW).toISOString();
    const id = insertHiddenAggregateRow(db, 'hidden-rotate-2', 'sub-b', null);
    const duplicateToken = 'hidden-token-dup-0003';
    db.prepare(
      `INSERT INTO aggregate_access_keys
        (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
         last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
         created_at, updated_at)
       VALUES (?, '自定义', '', ?, '****0003', ?, 0, 0, NULL, 0, 0, NULL, NULL, NULL, ?, ?)`,
    ).run(
      id,
      encryptCiphertext(key, duplicateToken),
      createHmac('sha256', key).update(duplicateToken).digest('hex'),
      now,
      now,
    );
    syncHiddenAggregateAccessKey(db, crypto, id, 'hidden-token-old-0004', now);
    syncHiddenAggregateAccessKey(db, crypto, id, duplicateToken, now);
    assert.equal(aggregateTokenState(db, id).access_token, null);
    const rows = hiddenKeyRows(db, id);
    assert.equal(rows.length, 1, '删除旧默认行并复用同摘要行');
    assert.equal(rows[0].name, '自定义');
    assert.equal(rows[0].enabled, 1, '重复摘要停用行恢复启用');
    assert.equal(decryptCiphertext(key, rows[0].key_cipher), duplicateToken);
  } finally {
    db.close();
  }
});

test('M-06c 隐藏链接轮换后重启：旧列无明文且新密钥可用', (t) => {
  const dataDir = tempDir(t);
  const key = generateSecretKey(path.join(dataDir, 'secret.key'));
  const now = new Date(NOW).toISOString();
  const first = initDb({ dataDir });
  try {
    const crypto = createB3bCrypto(path.join(dataDir, 'secret.key'));
    const id = insertHiddenAggregateRow(first.db, 'hidden-rotate-3', 'sub-c', 'legacy-token');
    syncHiddenAggregateAccessKey(first.db, crypto, id, 'hidden-token-restart-0005', now);
  } finally {
    first.db.close();
  }
  const reopened = initDb({ dataDir });
  try {
    const plaintextRows = reopened.db
      .prepare('SELECT slug, access_token FROM aggregates WHERE access_token IS NOT NULL')
      .all();
    assert.deepEqual(plaintextRows, [], '轮换并重启后库内无旧列明文');
    const tokenRow = reopened.db
      .prepare(
        `SELECT k.key_cipher FROM aggregates a
           JOIN aggregate_access_keys k ON k.aggregate_id = a.id
          WHERE a.slug = 'hidden-rotate-3' AND k.enabled = 1`,
      )
      .get() as { key_cipher?: string } | undefined;
    assert.ok(tokenRow?.key_cipher);
    assert.equal(decryptCiphertext(key, tokenRow.key_cipher), 'hidden-token-restart-0005');
  } finally {
    reopened.db.close();
  }
});

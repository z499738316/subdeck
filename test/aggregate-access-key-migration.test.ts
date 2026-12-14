// 4.5.0 → 4.6.0 聚合访问密钥迁移：默认密钥、幂等、隐藏订阅跳过、失败回退旧列。
// 只使用临时 DATA_DIR；先用手工 001+002 迁移目录造出 4.5 状态库。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { initDb } from '../src/platform/db.js';
import { applyMigrations } from '../src/platform/migrations/runner.js';
import { decryptCiphertext, generateSecretKey } from '../src/platform/crypto.js';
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
type AggregateRow = { id: number; access_keys_migrated: number; access_token: string };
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
    assert.equal(aggregate.access_token, token, '旧列镜像保持默认密钥');
  }
  const open = aggregateRow(db, 'legacy-open');
  assert.equal(open.access_keys_migrated, 1);
  assert.equal(keyRows(db, open.id).length, 0);
  const hidden = aggregateRow(db, 'legacy-hidden');
  assert.equal(hidden.access_keys_migrated, 0, '隐藏订阅不进入多密钥迁移');
  assert.equal(keyRows(db, hidden.id).length, 0);
  assert.equal(hidden.access_token, 'legacy-hidden-token-0008');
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

test('M-01 七类聚合迁移为默认密钥；隐藏订阅与无密钥聚合跳过', async (t) => {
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

test('M-02 迁移失败（缺 secret.key）不阻断启动、旧列回退可用，补 key 后重试成功', async (t) => {
  const { dataDir, tokens } = seedLegacy(t, { withKey: false });
  const rulesPath = `/rules/proxy/legacy-rules?token=${tokens.rules}`;
  const first = await openApp(dataDir);
  try {
    assert.equal((await first.app.inject({ method: 'GET', url: rulesPath })).statusCode, 200);
    const { db } = initDb({ dataDir });
    try {
      const aggregate = aggregateRow(db, 'legacy-rules');
      assert.equal(aggregate.access_keys_migrated, 0, '失败保持标记 0');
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

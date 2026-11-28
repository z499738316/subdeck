// 合并失败注入：事务内钥匙写入失败 → 集群/密钥/归档/聚合 targets 全部回滚、
// marker 不写；去掉注入后重跑一次成功且无重复。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-base-merge-fail-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_MCP_SCHEDULER = '0';
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const { db } = await import('../src/db.js');
const { AI_BASE_URL_MERGE_MARKER, runAiBaseUrlMergeMigration } =
  await import('../src/db/migrations/ai-base-url-merge.js');

const at = new Date().toISOString();

function insertResource(slug, name, models) {
  return Number(
    db
      .prepare(
        `INSERT INTO resources
          (slug, name, kind, rule_type, behavior, format, interval, description, content,
           enabled, revision, created_at, updated_at, ai_base_url, ai_models, ai_model_type)
         VALUES (?, ?, 'ai_model', '', 'classical', 'text', 86400, '', '', 1, 1, ?, ?,
                 'https://merge.example.com', ?, 'chat')`,
      )
      .run(slug, name, at, at, models).lastInsertRowid,
  );
}

function insertKey(resourceId, name, cipher, sort) {
  return db
    .prepare(
      `INSERT INTO ai_upstream_keys
        (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
       VALUES (?, ?, ?, '', 1, 10, ?, ?)`,
    )
    .run(resourceId, name, cipher, sort, at);
}

function count(sql, ...params) {
  return db.prepare(sql).get(...params).n;
}

const models = JSON.stringify([
  {
    model: 'model-a',
    mappings: ['model-a'],
    type: 'chat',
    endpoints: [{ name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  },
]);
const first = insertResource('fail-merge-a', '失败合并 A', models);
const second = insertResource('fail-merge-b', '失败合并 B', models);
insertKey(first, 'boom', 'cipher-fail-a', 0);
insertKey(second, 'ok', 'cipher-fail-b', 0);

const aggregateId = Number(
  db
    .prepare(
      `INSERT INTO aggregates
        (slug, name, kind, collection, config, rule_ids, rule_policies, options,
         access_token, enabled, hidden, revision, created_at, updated_at)
       VALUES ('fail-merge-agg', '失败合并聚合', 'ai', '', ?, '[]', '{}', '{}', NULL, 1, 0, 1, ?, ?)`,
    )
    .run(
      JSON.stringify({
        mode: 'primary_backup',
        targets: [
          { resourceId: first, model: 'model-a', type: 'chat', priority: 10, weight: 10 },
          { resourceId: second, model: 'model-a', type: 'chat', priority: 20, weight: 20 },
        ],
      }),
      at,
      at,
    ).lastInsertRowid,
);

db.prepare('DELETE FROM settings WHERE key = ?').run(AI_BASE_URL_MERGE_MARKER);

const configBefore = db
  .prepare('SELECT config FROM aggregates WHERE id = ?')
  .get(aggregateId).config;

test.after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('密钥写入失败：整体回滚、marker 不写、聚合不变', () => {
  db.exec(`
    CREATE TRIGGER fail_merge_key
    BEFORE INSERT ON ai_upstream_keys
    WHEN NEW.name = 'boom'
    BEGIN
      SELECT RAISE(ABORT, 'injected merge key failure');
    END;
  `);
  const result = runAiBaseUrlMergeMigration({});
  assert.equal(result.failed, true, JSON.stringify(result));
  assert.equal(result.skipped, true);
  assert.equal(count('SELECT COUNT(*) AS n FROM resources'), 2, '不得留下集群资源');
  assert.equal(count("SELECT COUNT(*) AS n FROM resources WHERE name LIKE 'AI 集群 · %'"), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM resources WHERE merged_into IS NOT NULL'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM ai_upstream_keys'), 2, '不得留下新密钥');
  assert.equal(
    count('SELECT COUNT(*) AS n FROM settings WHERE key = ?', AI_BASE_URL_MERGE_MARKER),
    0,
    '失败不写 marker',
  );
  assert.equal(
    db.prepare('SELECT config FROM aggregates WHERE id = ?').get(aggregateId).config,
    configBefore,
    '聚合 targets 不得半改写',
  );
});

test('去掉注入后重跑：一次成功、marker 写入、目标重映射', () => {
  db.exec('DROP TRIGGER fail_merge_key');
  const result = runAiBaseUrlMergeMigration({});
  assert.equal(result.failed, undefined, JSON.stringify(result));
  assert.equal(result.groups, 1);
  assert.equal(result.clusters, 1);
  assert.equal(result.keys, 2);
  assert.equal(
    count('SELECT COUNT(*) AS n FROM settings WHERE key = ?', AI_BASE_URL_MERGE_MARKER),
    1,
  );
  const cluster = db.prepare("SELECT * FROM resources WHERE name LIKE 'AI 集群 · %'").get();
  assert.ok(cluster);
  assert.equal(count('SELECT COUNT(*) AS n FROM resources WHERE merged_into = ?', cluster.id), 2);
  assert.equal(
    count('SELECT COUNT(*) AS n FROM ai_upstream_keys WHERE resource_id = ?', cluster.id),
    2,
  );
  const keyNames = db
    .prepare(
      `SELECT name FROM ai_upstream_keys
        WHERE resource_id = ? ORDER BY sort ASC, id ASC`,
    )
    .all(cluster.id)
    .map((row) => row.name);
  assert.deepEqual(keyNames, ['boom', 'ok'], '非泛化名称保留，顺序不变');
  assert.equal(new Set(keyNames).size, keyNames.length, '合并后名称唯一');
  assert.ok(
    keyNames.every((name) => name.trim() && name.length <= 60),
    '名称非空且不超过服务端上限',
  );
  const config = JSON.parse(
    db.prepare('SELECT config FROM aggregates WHERE id = ?').get(aggregateId).config,
  );
  assert.equal(config.targets.length, 1, '相同 (resourceId, model, type) 去重');
  assert.deepEqual(config.targets[0], {
    resourceId: Number(cluster.id),
    model: 'model-a',
    type: 'chat',
    priority: 20,
    weight: 20,
  });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM aggregates').get().n, 1, '不新建聚合');
  assert.deepEqual(runAiBaseUrlMergeMigration({}), { skipped: true });
});

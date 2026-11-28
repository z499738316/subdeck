// 2.6.0 方案 2 合并：密钥名称在集群内唯一、可区分。
// 覆盖泛化名称（空/默认密钥/密钥 N）、跨资源重名、同来源多把序号、
// 超长名称截断后的唯一性，以及名称只影响 name 列（密文/顺序/启停/权重不变）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-base-merge-names-'));
process.env.DATA_DIR = dataDir;
process.env.SUB_DECK_MCP_SCHEDULER = '0';
process.env.SUB_DECK_HOLIDAY_SCHEDULER = '0';

const { db } = await import('../src/db.js');
const { AI_BASE_URL_MERGE_MARKER, runAiBaseUrlMergeMigration } =
  await import('../src/db/migrations/ai-base-url-merge.js');
const { AI_UPSTREAM_KEY_NAME_MAX } =
  await import('../src/modules/ai-gateway/internal/upstream-key-utils.js');

const at = new Date().toISOString();

function insertResource({ slug, name, baseUrl, model }) {
  return Number(
    db
      .prepare(
        `INSERT INTO resources
          (slug, name, kind, rule_type, behavior, format, interval, description, content,
           enabled, revision, created_at, updated_at, ai_base_url, ai_models, ai_model_type)
         VALUES (?, ?, 'ai_model', '', 'classical', 'text', 86400, '', '', 1, 1, ?, ?,
                 ?, ?, 'chat')`,
      )
      .run(
        slug,
        name,
        at,
        at,
        baseUrl,
        JSON.stringify([
          {
            model,
            mappings: [model],
            type: 'chat',
            endpoints: [
              { name: 'chat', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
            ],
          },
        ]),
      ).lastInsertRowid,
  );
}

function insertKey({ resourceId, name, cipher, sort, enabled = 1, weight = 10 }) {
  db.prepare(
    `INSERT INTO ai_upstream_keys
      (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
     VALUES (?, ?, ?, '', ?, ?, ?, ?)`,
  ).run(resourceId, name, cipher, enabled, weight, sort, at);
}

const longPrefix = '长'.repeat(70);
const base = 'https://keys.example.com';
const r1 = insertResource({ slug: 'names-a', name: '账号甲', baseUrl: base, model: 'm-a' });
const r2 = insertResource({ slug: 'names-b', name: '账号乙', baseUrl: base, model: 'm-b' });
const r3 = insertResource({
  slug: 'names-c',
  name: `${longPrefix}甲`,
  baseUrl: base,
  model: 'm-c',
});
const r4 = insertResource({
  slug: 'names-d',
  name: `${longPrefix}乙`,
  baseUrl: base,
  model: 'm-d',
});
const r5 = insertResource({
  slug: 'names-e',
  name: `${longPrefix}丙`,
  baseUrl: base,
  model: 'm-e',
});

insertKey({ resourceId: r1, name: '密钥 1', cipher: 'nk-1', sort: 0, enabled: 0, weight: 30 });
insertKey({ resourceId: r1, name: '共享', cipher: 'nk-2', sort: 1 });
insertKey({ resourceId: r2, name: '默认密钥', cipher: 'nk-3', sort: 0 });
insertKey({ resourceId: r2, name: '共享', cipher: 'nk-4', sort: 1 });
insertKey({ resourceId: r2, name: '', cipher: 'nk-5', sort: 2 });
insertKey({ resourceId: r3, name: '密钥 3', cipher: 'nk-6', sort: 0 });
insertKey({ resourceId: r3, name: '自定义名称', cipher: 'nk-7', sort: 1 });
insertKey({ resourceId: r4, name: '密钥 4', cipher: 'nk-8', sort: 0 });
insertKey({ resourceId: r5, name: '密钥 5', cipher: 'nk-9', sort: 0 });

// 第二组：名称与第一组相同，验证 used 集合按集群隔离（不应被跨集群追加序号）。
const base2 = 'https://keys2.example.com';
const r6 = insertResource({ slug: 'names-f', name: '账号甲', baseUrl: base2, model: 'm-f' });
const r7 = insertResource({ slug: 'names-g', name: '账号乙', baseUrl: base2, model: 'm-g' });
insertKey({ resourceId: r6, name: '密钥 1', cipher: 'nk-10', sort: 0 });
insertKey({ resourceId: r7, name: '密钥 2', cipher: 'nk-11', sort: 0 });

db.prepare('DELETE FROM settings WHERE key = ?').run(AI_BASE_URL_MERGE_MARKER);

test.after(() => {
  try {
    db.close();
  } catch {
    /* ignore */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function clusterByName(name) {
  const row = db.prepare('SELECT * FROM resources WHERE name = ?').get(name);
  assert.ok(row, `缺少集群 ${name}`);
  return row;
}

function keyRows(resourceId) {
  return db
    .prepare(
      `SELECT name, key_cipher, sort, enabled, weight
         FROM ai_upstream_keys WHERE resource_id = ? ORDER BY sort ASC, id ASC`,
    )
    .all(Number(resourceId));
}

function assertKeyNames(keys) {
  const names = keys.map((row) => row.name);
  assert.equal(new Set(names).size, names.length, '集群内名称唯一');
  for (const name of names) {
    assert.ok(name && name.trim(), '名称非空');
    assert.ok(
      name.length <= AI_UPSTREAM_KEY_NAME_MAX,
      `名称长度 ${name.length} 不得超过 ${AI_UPSTREAM_KEY_NAME_MAX}`,
    );
  }
}

test('合并后密钥名称唯一可区分：泛化/重名/同来源/截断', () => {
  const result = runAiBaseUrlMergeMigration({});
  assert.equal(result.failed, undefined, JSON.stringify(result));
  assert.equal(result.groups, 2);
  assert.equal(result.keys, 11);

  const cluster = clusterByName('AI 集群 · keys.example.com');
  const keys = keyRows(cluster.id);
  const clipped = longPrefix.slice(0, AI_UPSTREAM_KEY_NAME_MAX);
  const clippedSeq = longPrefix.slice(0, AI_UPSTREAM_KEY_NAME_MAX - ' · 2'.length);
  assert.deepEqual(
    keys.map((row) => row.name),
    [
      '账号甲',
      '共享',
      '账号乙',
      '账号乙 · 2',
      '账号乙 · 3',
      clipped,
      '自定义名称',
      `${clippedSeq} · 2`,
      `${clippedSeq} · 3`,
    ],
    '泛化名称改用来源资源名；重名再用来源名/序号；超长截断且加序号后仍唯一',
  );
  assertKeyNames(keys);
  assert.deepEqual(
    keys.map((row) => [row.key_cipher, row.sort, row.enabled, row.weight]),
    [
      ['nk-1', 1, 0, 30],
      ['nk-2', 2, 1, 10],
      ['nk-3', 3, 1, 10],
      ['nk-4', 4, 1, 10],
      ['nk-5', 5, 1, 10],
      ['nk-6', 6, 1, 10],
      ['nk-7', 7, 1, 10],
      ['nk-8', 8, 1, 10],
      ['nk-9', 9, 1, 10],
    ],
    '只改名称：密文、sort、enabled、weight 保持原语义',
  );
  assert.equal(cluster.ai_key, 'nk-1', 'ai_key 镜像第一把密文');
  assert.ok(
    keys.every((row) => !/^密钥\s*\d*$/.test(row.name)),
    '不得留下「密钥 N」泛化名称',
  );

  const other = clusterByName('AI 集群 · keys2.example.com');
  const otherKeys = keyRows(other.id);
  assert.deepEqual(
    otherKeys.map((row) => row.name),
    ['账号甲', '账号乙'],
    '名称去重按集群隔离，不影响其他集群',
  );
  assertKeyNames(otherKeys);
});

test('二次运行：marker 生效，名称等数据零变化', () => {
  const snapshot = db
    .prepare(
      `SELECT id, resource_id, name, key_cipher, sort, enabled, weight
         FROM ai_upstream_keys ORDER BY id`,
    )
    .all();
  assert.deepEqual(runAiBaseUrlMergeMigration({}), { skipped: true });
  assert.deepEqual(
    db
      .prepare(
        `SELECT id, resource_id, name, key_cipher, sort, enabled, weight
           FROM ai_upstream_keys ORDER BY id`,
      )
      .all(),
    snapshot,
  );
});

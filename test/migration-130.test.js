/**
 * W4 集成检查（AC-V-02）：1.30.0 schema 迁移幂等。
 *
 * 两条路径：
 * 1. 已有 1.29.1 库升级：用冻结的 1.29.1 schema fixture 建库并写入旧数据，
 *    连续两次加载当前 src/db.js，新增表/列只补一次，旧数据保持不变；
 * 2. 空库初始化：连续两次加载，schema 一致且新增列默认值正确。
 *
 * 全程使用临时 DATA_DIR，不触碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Database } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const helper = path.join(root, 'test', 'helpers', 'db-schema-probe.mjs');
const legacySchema = fs.readFileSync(
  path.join(root, 'test', 'fixtures', 'legacy-1.29.1-schema.sql'),
  'utf8',
);

/** 1.30.0 新增、1.29.1 不存在的表。 */
const NEW_TABLES = [
  'aggregate_versions',
  'ai_upstream_keys',
  'ai_usage_counters',
  'family_service_checks',
  'family_services',
  'holiday_cache',
  'holiday_fetch_state',
  'mcp_servers',
  'tvbox_check_runs',
  'tvbox_checks',
  'tvbox_live_channels',
];

/** 1.30.0 新增、1.29.1 不存在的 resources 列。 */
const NEW_RESOURCE_COLUMNS = [
  'ai_budget',
  'ai_key_strategy',
  'tvbox_epg_template',
  'tvbox_logo_template',
];

function runProbe(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', helper], {
      cwd: root,
      env: { ...process.env, DATA_DIR: dataDir, SUB_DECK_HOLIDAY_SCHEDULER: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`db schema probe 退出码 ${code}\n${stderr}\n${stdout}`));
        return;
      }
      const line = stdout
        .split('\n')
        .map((item) => item.trim())
        .filter((item) => item.startsWith('{'))
        .pop();
      assert.ok(line, `db schema probe 没有输出 JSON：\n${stdout}\n${stderr}`);
      resolve(JSON.parse(line));
    });
  });
}

function withDb(dataDir, fn) {
  const db = new Database(path.join(dataDir, 'subdeck.db'));
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function countRows(db, table) {
  return db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
}

function createLegacyDatabase(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  withDb(dataDir, (db) => {
    db.exec(legacySchema);
    db.exec(`
      INSERT INTO settings (key, value) VALUES ('legacy_setting', 'legacy-value');

      INSERT INTO resources
        (slug, name, kind, behavior, format, interval, description, content,
         access_token, enabled, revision, created_at, updated_at,
         source_url, rule_type, ai_key, ai_billing_mode)
      VALUES
        ('legacy-rule', '旧版规则', 'rules', 'classical', 'text', 86400,
         '迁移前描述', 'legacy-content-payload', NULL, 1, 7,
         '2026-01-01T00:00:00.000Z', '2026-02-02T00:00:00.000Z',
         '', 'proxy', '', 'usage');

      INSERT INTO resource_versions
        (resource_id, version_no, created_at, actor, source, content_bytes,
         content_hash, summary, payload_version, ai_flags, payload_encrypted)
      VALUES
        (1, 7, '2026-02-02T00:00:00.000Z', 'legacy', 'manual', 21,
         'legacy-hash', '{}', 1, '{}', '');

      INSERT INTO aggregates
        (slug, name, collection, rule_ids, rule_policies, options, access_token,
         enabled, revision, cached_content, cached_at, created_at, updated_at,
         kind, config, hidden)
      VALUES
        ('legacy-sub', '旧聚合', 'substore', '[1]', '{}', '{}', 'legacy-token',
         1, 2, 'cached', '2026-02-02T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
         '2026-02-02T00:00:00.000Z', 'substore', '{"subscriptions":["旧订阅"]}', 0);

      INSERT INTO subscription_states (name, enabled, updated_at)
      VALUES ('旧订阅', 0, '2026-02-02T00:00:00.000Z');

      INSERT INTO access_logs
        (created_at, kind, target_type, target_id, target_name, slug, variant,
         method, path, status, bytes, duration_ms, ip, user_agent, detail)
      VALUES
        ('2026-02-02T00:00:00.000Z', 'rules', 'resource', 1, '旧版规则',
         'legacy-rule', 'list', 'GET', '/rules/proxy/legacy-rule.list', 200,
         1234, 12, '127.0.0.1', 'legacy-agent', '{}');
    `);
  });
}

test('已有 1.29.1 库升级：补齐 1.30.0 表/列且不破坏旧数据，重复加载幂等', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-130-upgrade-'));
  try {
    createLegacyDatabase(dataDir);

    // 升级前：1.30.0 的表与列不应存在（直接读库，不加载当前 db.js）。
    assertLegacySchemaBeforeUpgrade(dataDir);

    const first = await runProbe(dataDir);
    assertUpgradedSchema(first);
    assertLegacyDataPreserved(dataDir);

    const second = await runProbe(dataDir);
    assert.deepEqual(second, first, '第二次加载不应改变 schema');

    assertPostUpgradeDataStable(dataDir);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

function assertLegacySchemaBeforeUpgrade(dataDir) {
  withDb(dataDir, (db) => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name);
    for (const table of NEW_TABLES) {
      assert.ok(!tables.includes(table), `升级前不应存在表 ${table}`);
    }
    const resourceColumns = db
      .prepare('PRAGMA table_info(resources)')
      .all()
      .map((row) => row.name);
    for (const column of NEW_RESOURCE_COLUMNS) {
      assert.ok(!resourceColumns.includes(column), `升级前不应存在列 resources.${column}`);
    }
  });
}

function assertUpgradedSchema(first) {
  for (const table of NEW_TABLES) {
    assert.ok(first.tables.includes(table), `升级后缺少表 ${table}`);
  }
  for (const column of NEW_RESOURCE_COLUMNS) {
    assert.ok(first.columns.resources.includes(column), `升级后缺少列 resources.${column}`);
  }
}

function assertLegacyDataPreserved(dataDir) {
  withDb(dataDir, (db) => {
    assertLegacyIntegrityAndResource(db);
    assertLegacyAggregateAndSettings(db);
  });
}

function assertLegacyIntegrityAndResource(db) {
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  const resource = {
    ...db
      .prepare(
        `SELECT slug, name, content, revision, enabled, rule_type, ai_key,
                    ai_billing_mode, ai_budget, ai_key_strategy,
                    tvbox_epg_template, tvbox_logo_template
               FROM resources WHERE id = 1`,
      )
      .get(),
  };
  assert.deepEqual(resource, {
    slug: 'legacy-rule',
    name: '旧版规则',
    content: 'legacy-content-payload',
    revision: 7,
    enabled: 1,
    rule_type: 'proxy',
    ai_key: '',
    ai_billing_mode: 'usage',
    ai_budget: '',
    ai_key_strategy: 'rotate',
    tvbox_epg_template: '',
    tvbox_logo_template: '',
  });

  const version = {
    ...db
      .prepare('SELECT resource_id, version_no, source, content_hash FROM resource_versions')
      .get(),
  };
  assert.deepEqual(version, {
    resource_id: 1,
    version_no: 7,
    source: 'manual',
    content_hash: 'legacy-hash',
  });
}

function assertLegacyAggregateAndSettings(db) {
  const aggregate = db
    .prepare('SELECT slug, revision, config, hidden, cached_content FROM aggregates')
    .get();
  assert.equal(aggregate.slug, 'legacy-sub');
  assert.equal(aggregate.revision, 2);
  assert.equal(aggregate.hidden, 0);
  assert.equal(aggregate.cached_content, 'cached');
  assert.deepEqual(JSON.parse(aggregate.config), { subscriptions: ['旧订阅'] });

  assert.equal(
    db.prepare("SELECT value FROM settings WHERE key = 'legacy_setting'").get().value,
    'legacy-value',
  );
  assert.equal(
    db.prepare("SELECT enabled FROM subscription_states WHERE name = '旧订阅'").get().enabled,
    0,
  );
  assert.equal(
    db.prepare("SELECT model FROM access_logs WHERE slug = 'legacy-rule'").get().model,
    '',
  );
  assert.equal(countRows(db, 'resources'), 1);
  assert.equal(countRows(db, 'resource_versions'), 1);
  // 发布口径转换会为未覆盖的旧规则资源自动建 1 个单资源聚合（不删除旧聚合）。
  assert.equal(countRows(db, 'aggregates'), 2);
  const auto = db
    .prepare(
      "SELECT slug, name, kind, access_token, enabled, hidden FROM aggregates WHERE name LIKE '% · 单资源'",
    )
    .get();
  assert.equal(auto.name, '旧版规则 · 单资源');
  assert.equal(auto.kind, 'rules');
  assert.equal(auto.enabled, 1);
  assert.equal(auto.hidden, 0);
  assert.equal(
    db.prepare('SELECT access_token FROM resources WHERE id = 1').get().access_token,
    null,
  );
  // 1.32.0 的 MCP schema 迁移、发布口径转换与 AI 资源 base URL 合并各写入一个 marker，
  // settings 从 1 行变 4 行；旧键 legacy_setting 已在上方断言仍然保留。
  assert.equal(
    db.prepare("SELECT value FROM settings WHERE key = 'mcp_schema_version'").get().value,
    '2',
  );
  assert.ok(
    db.prepare("SELECT value FROM settings WHERE key = 'publish_conversion_v1'").get(),
    '发布口径转换 marker 应存在',
  );
  assert.ok(
    db.prepare("SELECT value FROM settings WHERE key = 'ai_base_url_merge_v1'").get(),
    'AI 资源 base URL 合并 marker 应存在',
  );
  assert.equal(countRows(db, 'settings'), 4);
}

function assertPostUpgradeDataStable(dataDir) {
  withDb(dataDir, (db) => {
    assert.equal(countRows(db, 'resources'), 1);
    assert.equal(countRows(db, 'resource_versions'), 1);
    assert.equal(countRows(db, 'aggregates'), 2);
    assert.equal(countRows(db, 'settings'), 4);
    assert.equal(
      db.prepare("SELECT value FROM settings WHERE key = 'legacy_setting'").get().value,
      'legacy-value',
    );
    assert.equal(
      db.prepare("SELECT value FROM settings WHERE key = 'mcp_schema_version'").get().value,
      '2',
    );
    assert.equal(countRows(db, 'subscription_states'), 1);
    assert.equal(countRows(db, 'access_logs'), 1);
    for (const table of NEW_TABLES) {
      assert.equal(countRows(db, table), 0, `新表 ${table} 不应凭空产生数据`);
    }
  });
}

test('空库初始化：1.30.0 表/列完整，连续两次加载 schema 一致', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-130-empty-'));
  try {
    const first = await runProbe(dataDir);
    for (const table of NEW_TABLES) {
      assert.ok(first.tables.includes(table), `空库缺少表 ${table}`);
    }
    for (const column of NEW_RESOURCE_COLUMNS) {
      assert.ok(first.columns.resources.includes(column), `空库缺少列 resources.${column}`);
    }
    assert.ok(first.tables.includes('settings'));
    assert.ok(first.tables.includes('resources'));
    assert.ok(first.tables.includes('aggregates'));
    assert.ok(first.indexes.includes('idx_resources_kind'));

    withDb(dataDir, (db) => {
      db.prepare(
        `INSERT INTO resources (slug, name, kind, created_at, updated_at)
         VALUES ('empty-db', '空库资源', 'rules', '2026-11-07T00:00:00.000Z',
                 '2026-11-07T00:00:00.000Z')`,
      ).run();
      const row = {
        ...db
          .prepare(
            `SELECT ai_budget, ai_key_strategy, tvbox_epg_template,
                    tvbox_logo_template, behavior, format, interval
               FROM resources WHERE slug = 'empty-db'`,
          )
          .get(),
      };
      assert.deepEqual(row, {
        ai_budget: '',
        ai_key_strategy: 'rotate',
        tvbox_epg_template: '',
        tvbox_logo_template: '',
        behavior: 'classical',
        format: 'text',
        interval: 86400,
      });
    });

    const second = await runProbe(dataDir);
    assert.deepEqual(second, first, '第二次加载不应改变空库 schema');
    withDb(dataDir, (db) => {
      assert.equal(countRows(db, 'resources'), 1);
    });
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

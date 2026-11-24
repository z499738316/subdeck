import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Database } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

/*
 * 1.32.0 MCP schema 一次性重建：
 * - 只 drop/重建 9 张 MCP 表白名单；
 * - 旧 MCP 配置 / Profile / 工具开关 / Token 明确不迁移；
 * - 非 MCP 表、审计与访问日志、资源数据一条都不动；
 * - settings.mcp_schema_version='2' 后重复加载不再破坏新数据。
 */

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = fs.readFileSync(
  path.join(rootDir, 'test/fixtures/legacy-1.31.0-mcp.sql'),
  'utf8'
);
const probeScript = path.join(rootDir, 'test/helpers/db-schema-probe.mjs');

const MCP_TABLES = [
  'mcp_servers',
  'mcp_profiles',
  'mcp_profile_tools',
  'mcp_tool_prefs',
  'mcp_tokens',
  'mcp_aggregations',
  'mcp_aggregation_servers',
  'mcp_aggregation_tools',
  'mcp_tool_cache',
];

function runProbe(dataDir) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [probeScript], {
      cwd: rootDir,
      env: { ...process.env, DATA_DIR: dataDir, PROXY_SECRET: '', ADMIN_PASSWORD: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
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
    db.exec(fixture);
  });
}

test('1.31.0 旧库升级：只重建 9 张 MCP 表，旧 MCP 数据不迁移，非 MCP 数据不变', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-migrate-'));
  try {
    createLegacyDatabase(dataDir);

    // 升级前确认是旧结构（1.31 的 Token 使用 prefix/scope，无端点绑定）。
    assertLegacySchemaBeforeUpgrade(dataDir);

    const first = await runProbe(dataDir);
    assertUpgradedSchema(first);
    assertLegacyDataPreserved(dataDir);

    // 模拟升级后用户新建的 MCP 数据：第二次加载必须原样保留。
    insertPostUpgradeData(dataDir);

    const second = await runProbe(dataDir);
    assert.deepEqual(second, first, '第二次加载不应改变 schema');

    assertPostUpgradeDataPreserved(dataDir);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

function assertLegacySchemaBeforeUpgrade(dataDir) {
  withDb(dataDir, (db) => {
    assert.ok(
      db.prepare('PRAGMA table_info(mcp_tokens)').all().some((row) => row.name === 'prefix')
    );
    assert.equal(
      db.prepare('PRAGMA table_info(mcp_tokens)').all().some((row) => row.name === 'endpoint_type'),
      false
    );
    assert.equal(countRows(db, 'mcp_servers'), 1);
    assert.equal(countRows(db, 'mcp_tokens'), 1);
  });
}

function assertUpgradedSchema(first) {
  for (const table of MCP_TABLES) {
    assert.ok(first.tables.includes(table), `升级后缺少 MCP 表 ${table}`);
  }

  const serverColumns = first.columns.mcp_servers;
  for (const column of ['slug', 'direct_enabled', 'builtin', 'locked', 'last_error']) {
    assert.ok(serverColumns.includes(column), `mcp_servers 缺少列 ${column}`);
  }
  const tokenColumns = first.columns.mcp_tokens;
  for (const column of [
    'endpoint_type',
    'endpoint_id',
    'token_prefix',
    'tool_scope',
    'enabled',
  ]) {
    assert.ok(tokenColumns.includes(column), `mcp_tokens 缺少列 ${column}`);
  }
  assert.deepEqual(first.columns.mcp_tool_prefs, ['server_id', 'tool_name', 'enabled', 'updated_at']);
  assert.deepEqual(first.columns.mcp_aggregation_tools, [
    'aggregation_id',
    'server_id',
    'tool_name',
    'enabled',
  ]);
  assert.ok(first.columns.mcp_tool_cache.includes('tools_json'));
}

function assertLegacyDataPreserved(dataDir) {
  withDb(dataDir, (db) => {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

    // 旧 MCP 数据全部丢弃（用户确认可重来）。
    for (const table of MCP_TABLES) {
      assert.equal(countRows(db, table), 0, `旧 MCP 表 ${table} 不应迁移数据`);
    }

    // 非 MCP 数据逐条保留。
    assert.equal(
      db.prepare("SELECT value FROM settings WHERE key = 'legacy_setting'").get().value,
      'legacy-value'
    );
    assert.equal(
      db.prepare("SELECT value FROM settings WHERE key = 'public_base_url'").get().value,
      'https://legacy.example.com'
    );
    assert.equal(
      db.prepare("SELECT value FROM settings WHERE key = 'mcp_tools_version'").get().value,
      '7'
    );
    const resource = db
      .prepare('SELECT slug, name, content, revision FROM resources')
      .get();
    assert.deepEqual({ ...resource }, {
      slug: 'legacy-rule',
      name: '旧版规则',
      content: 'legacy-content-payload',
      revision: 3,
    });
    assert.equal(countRows(db, 'audit_logs'), 2);
    assert.equal(
      db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'mcp.call'").get().c,
      1,
      '旧审计日志不得因 MCP 表重建被删除'
    );

    // 一次迁移标记：后续启动不再 drop。
    assert.equal(
      db.prepare("SELECT value FROM settings WHERE key = 'mcp_schema_version'").get().value,
      '2'
    );
  });
}

function insertPostUpgradeData(dataDir) {
  withDb(dataDir, (db) => {
    db.prepare(
      `INSERT INTO mcp_servers (name, slug, transport, config_cipher, host, enabled, direct_enabled, created_at, updated_at)
         VALUES ('新资源', 'new-resource', 'http', 'cipher', 'example.com', 1, 1, '2026-01-01', '2026-01-01')`
    ).run();
    db.prepare(
      `INSERT INTO mcp_tokens
           (name, endpoint_type, endpoint_id, profile, token_hash, token_prefix, created_at)
         VALUES ('新 Token', 'resource', 1, 'readonly', 'hash-new', 'sdk_newprefix', '2026-01-01')`
    ).run();
    db.prepare(
      "INSERT INTO settings (key, value) VALUES ('after_upgrade', 'keep-me') ON CONFLICT(key) DO UPDATE SET value = 'keep-me'"
    ).run();
  });
}

function assertPostUpgradeDataPreserved(dataDir) {
  withDb(dataDir, (db) => {
    assert.equal(
      db.prepare("SELECT value FROM settings WHERE key = 'after_upgrade'").get().value,
      'keep-me'
    );
    assert.equal(countRows(db, 'mcp_servers'), 1);
    assert.equal(countRows(db, 'mcp_tokens'), 1);
    assert.equal(
      db.prepare("SELECT direct_enabled FROM mcp_servers WHERE slug = 'new-resource'").get()
        .direct_enabled,
      1
    );
    assert.equal(
      db.prepare("SELECT endpoint_type FROM mcp_tokens WHERE name = '新 Token'").get()
        .endpoint_type,
      'resource'
    );
  });
}

test('空库直接创建 9 张 MCP 表，写入 marker 且不产生内置物理行', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-empty-'));
  try {
    const first = await runProbe(dataDir);
    for (const table of MCP_TABLES) {
      assert.ok(first.tables.includes(table), `空库缺少 MCP 表 ${table}`);
    }
    withDb(dataDir, (db) => {
      assert.equal(
        db.prepare("SELECT value FROM settings WHERE key = 'mcp_schema_version'").get().value,
        '2'
      );
      assert.equal(countRows(db, 'mcp_servers'), 0, '内置 subdeck 不写物理行');
      assert.equal(countRows(db, 'mcp_tokens'), 0);
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
    });
    const second = await runProbe(dataDir);
    assert.deepEqual(second, first);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

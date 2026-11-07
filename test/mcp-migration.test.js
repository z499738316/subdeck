import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-migration-'));
process.env.DATA_DIR = dataDir;

const { db } = await import('../src/db.js');
const mcp = await import('../src/mcp-server.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function columns(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

test('1.31.0 schema 只新增 MCP 表，字段完整且不写内置物理行', () => {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  for (const table of ['mcp_profiles', 'mcp_profile_tools', 'mcp_tool_prefs', 'mcp_tokens']) {
    assert.ok(tables.includes(table), `缺少新表 ${table}`);
  }
  assert.deepEqual(columns('mcp_tokens'), [
    'id',
    'name',
    'prefix',
    'token_hash',
    'profile',
    'scope',
    'rate_limit',
    'expires_at',
    'revoked_at',
    'last_used_at',
    'created_at',
  ]);
  assert.deepEqual(columns('mcp_tool_prefs'), ['tool_name', 'enabled', 'updated_at']);
  assert.deepEqual(columns('mcp_profile_tools'), ['profile_key', 'tool_name', 'enabled']);

  // 旧表列未改动；内置服务不写入 mcp_servers。
  assert.deepEqual(columns('mcp_servers'), [
    'id',
    'name',
    'transport',
    'config_cipher',
    'host',
    'enabled',
    'last_check_status',
    'last_check_at',
    'created_at',
    'updated_at',
  ]);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM mcp_servers').get().c, 0);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('新设置缺失时幂等默认开启；显式停用只写一行且可恢复', () => {
  assert.equal(
    db.prepare("SELECT COUNT(*) AS c FROM settings WHERE key = 'mcp_builtin_enabled'").get().c,
    0
  );
  assert.equal(mcp.getMcpBuiltinEnabled(), true);

  mcp.ensureMcpProfiles();
  mcp.ensureMcpProfiles();
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM mcp_profiles').get().c, 4);

  mcp.setMcpBuiltinEnabled(false);
  assert.equal(
    db.prepare("SELECT value FROM settings WHERE key = 'mcp_builtin_enabled'").get().value,
    '0'
  );
  assert.equal(mcp.getMcpBuiltinEnabled(), false);
  mcp.setMcpBuiltinEnabled(true);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS c FROM settings WHERE key = 'mcp_builtin_enabled'").get().c,
    1
  );
  assert.equal(mcp.getMcpBuiltinEnabled(), true);
});

test('工具开关表只存差异行，重置后可回到默认且不删 Token/设置', () => {
  const token = mcp.createMcpToken({ name: '幂等', profile: 'readonly' });
  assert.ok(token.item.id > 0);

  mcp.updateMcpToolPrefs({ tools: { list_resources: false }, categories: { admin: false } });
  assert.ok(db.prepare('SELECT COUNT(*) AS c FROM mcp_tool_prefs').get().c >= 2);
  assert.equal(mcp.resetMcpToolPrefs().effectiveCount, mcp.getEffectiveTools({ profile: 'full' }).length);
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM mcp_tool_prefs').get().c, 0);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS c FROM mcp_tokens WHERE name = '幂等'").get().c,
    1
  );
  assert.equal(mcp.getMcpBuiltinEnabled(), true);
});

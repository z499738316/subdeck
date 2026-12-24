/*
 * B5b-AC-08 数据适配：3.0 baseline 结构、2.10.2 夹具迁移保留、内置 Profile 播种。
 * 临时 DATA_DIR；不访问外网；不读写仓库 data/。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { Database } from 'node:sqlite';
import type { SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/composition/fastify-app.js';
import { decryptCiphertext } from '../src/platform/crypto.js';
import { initDb } from '../src/platform/db.js';
import { closeB5b, createB5bApp } from './helpers/b5b-app.ts';
import { AI_TOOL_REGISTRY } from '../src/modules/ai-tools/core.js';
import { createBuiltinService } from '../src/modules/b5b/mcp/profiles.js';
import { createFixture, removeDir, sha256File, sha256Text } from './fixtures/2.10.2/seed.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';
import { FULL_CHAIN_TABLE_COUNT } from './helpers/structure-baseline.ts';

type B5bContext = Awaited<ReturnType<typeof createB5bApp>>;
type HttpResult = Awaited<ReturnType<B5bContext['request']>>;
type RequestOptions = {
  body?: unknown;
  headers?: Record<string, string>;
  origin?: string | null;
};
type Context = Omit<B5bContext, 'request'> & {
  request: (method: string, url: string, options?: RequestOptions) => Promise<HttpResult>;
};
type Fixture = ReturnType<typeof createFixture>;
type ServerRow = {
  id: number;
  name: string;
  slug: string;
  transport: string;
  config_cipher: string;
  host: string;
  enabled: number;
  direct_enabled: number;
  builtin: number;
  locked: number;
  last_check_status: string;
  last_check_at: string;
  created_at: string;
  updated_at: string;
};
type MemberRow = {
  id: number;
  aggregation_id: number;
  name: string;
  slug: string;
  transport: string;
  config_cipher: string;
  host: string;
  enabled: number;
  last_check_status: string;
  created_at: string;
  updated_at: string;
};

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATION_CLI = path.join(ROOT, 'dist', 'scripts', 'migrate-2.10.2-to-3.0.js');

// 3.0 baseline 的 9 张 mcp 表与列数（PRAGMA table_info 口径）。
const MCP_TABLE_COLUMNS = Object.freeze({
  mcp_servers: 16,
  mcp_profiles: 7,
  mcp_profile_tools: 3,
  mcp_tool_prefs: 4,
  mcp_tokens: 15,
  mcp_aggregations: 9,
  mcp_aggregation_versions: 11,
  mcp_aggregation_servers: 14,
  mcp_aggregation_tools: 4,
  mcp_tool_cache: 6,
});

// 2.10.2 → 3.0 的 8 张 mcp copy 表（mcp_tool_cache 属派生表，迁移后重置为 0 行）。
const MCP_COPY_TABLES = Object.freeze([
  'mcp_servers',
  'mcp_profiles',
  'mcp_profile_tools',
  'mcp_tool_prefs',
  'mcp_tokens',
  'mcp_aggregations',
  'mcp_aggregation_servers',
  'mcp_aggregation_tools',
]);

// 批次 10j：单行查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: Database, sql: string, ...params: SQLInputValue[]) {
  const row = db.prepare(sql).get(...params);
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

// 批次 10j：app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

function makeTempDir(t: TestContext, prefix: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function listTables(db: Database): string[] {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all()
    .map((row) => String(row.name));
}

function tableColumns(db: Database, table: string): string[] {
  return db
    .prepare(`PRAGMA table_info("${table}")`)
    .all()
    .map((row) => String(row.name));
}

function tableCount(db: Database, table: string) {
  return Number(requireRow(db, `SELECT COUNT(*) AS count FROM "${table}"`).count);
}

function copyTableCounts(db: Database) {
  const counts: Record<string, number> = {};
  for (const table of MCP_COPY_TABLES) counts[table] = tableCount(db, table);
  return counts;
}

function openReadOnly(filePath: string) {
  return new Database(filePath, { readOnly: true });
}

test('B5b-AC-08：3.0 baseline 57 表、10 张 mcp 表列数与 integrity_check', (t: TestContext) => {
  const dir = makeTempDir(t, 'subdeck-b5b-data-baseline-');
  const { db } = initDb({ dataDir: dir });
  try {
    const tables = listTables(db);
    assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT);
    assert.ok(tables.includes('schema_migrations'), '缺少 schema_migrations');
    // 无新增 mcp 功能表：集合与 9 张清单完全一致；
    // 4.5.0 的 mcp_aggregate_expiry_notice_state 是通知去重状态表，不计入 mcp 功能表。
    assert.deepEqual(
      tables.filter(
        (name) => name.startsWith('mcp_') && name !== 'mcp_aggregate_expiry_notice_state',
      ),
      Object.keys(MCP_TABLE_COLUMNS).sort(),
    );
    for (const [table, expected] of Object.entries(MCP_TABLE_COLUMNS)) {
      assert.equal(tableColumns(db, table).length, expected, table);
    }
    assert.equal(requireRow(db, 'PRAGMA integrity_check').integrity_check, 'ok');
  } finally {
    db.close();
  }
});

function migrateFixture(t: TestContext) {
  const fixture = createFixture();
  const target = makeTempDir(t, 'subdeck-b5b-data-migrate-');
  t.after(() => removeDir(fixture.dir));

  // 夹具自带 1 行 mcp_tool_cache，迁移应把派生表重置为 0 行。
  const source = new Database(fixture.dbPath, { readOnly: true });
  try {
    assert.equal(tableCount(source, 'mcp_tool_cache'), 1);
  } finally {
    source.close();
  }

  const sourceSha = sha256File(fixture.dbPath);
  const result = spawnSync(
    process.execPath,
    [
      MIGRATION_CLI,
      '--source-db',
      fixture.dbPath,
      '--key-file',
      fixture.keyPath,
      '--data-dir',
      target,
    ],
    { encoding: 'utf8', cwd: ROOT },
  );
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /status=migrated/);
  // 迁移只读源库：SHA 不变，且不在目标目录生成 key。
  assert.equal(sha256File(fixture.dbPath), sourceSha);
  assert.equal(fs.existsSync(path.join(target, 'secret.key')), false);

  const targetDb = openReadOnly(path.join(target, 'subdeck.db'));
  const fixtureDb = openReadOnly(fixture.dbPath);
  t.after(() => {
    fixtureDb.close();
    targetDb.close();
  });
  return { fixture, targetDb, fixtureDb };
}

function assertMigratedServer(targetDb: Database, fixture: Fixture) {
  const server = targetDb
    .prepare(
      `SELECT id, name, slug, transport, config_cipher, host, enabled, direct_enabled,
              builtin, locked, last_check_status, last_check_at, created_at, updated_at
         FROM mcp_servers ORDER BY id`,
    )
    .get() as ServerRow;
  assert.equal(server.id, 1);
  assert.equal(server.name, 'Fixture MCP');
  assert.equal(server.slug, 'fixture-mcp');
  assert.equal(server.transport, 'stdio');
  assert.equal(server.host, '');
  assert.equal(server.enabled, 1);
  assert.equal(server.direct_enabled, 0);
  assert.equal(server.builtin, 0);
  assert.equal(server.locked, 0);
  assert.equal(server.last_check_status, 'ok');
  assert.equal(server.last_check_at, '2026-01-02T03:04:05.000Z');
  assert.equal(server.created_at, '2026-01-01T00:00:00.000Z');
  assert.equal(server.updated_at, '2026-01-02T03:04:05.000Z');
  // 夹具密文保留原文，用夹具 key 可解密回哨兵。
  assert.equal(decryptCiphertext(fixture.key, server.config_cipher), '{"command":"fixture"}');
}

function assertMigratedProfiles(targetDb: Database) {
  const profile = requireRow(
    targetDb,
    'SELECT id, key, name, readonly, created_at, updated_at FROM mcp_profiles',
  );
  assert.equal(profile.id, 1);
  assert.equal(profile.key, 'readonly');
  assert.equal(profile.name, 'Read Only');
  assert.equal(profile.readonly, 1);
  assert.equal(profile.created_at, '2026-01-01T00:00:00.000Z');
  assert.equal(profile.updated_at, '2026-01-02T03:04:05.000Z');

  const profileTool = requireRow(
    targetDb,
    'SELECT profile_key, tool_name, enabled FROM mcp_profile_tools',
  );
  assert.equal(profileTool.profile_key, 'readonly');
  assert.equal(profileTool.tool_name, 'fixture_tool');
  assert.equal(profileTool.enabled, 1);

  const pref = requireRow(
    targetDb,
    'SELECT server_id, tool_name, enabled, updated_at FROM mcp_tool_prefs',
  );
  assert.equal(pref.server_id, 0);
  assert.equal(pref.tool_name, 'fixture_tool');
  assert.equal(pref.enabled, 1);
  assert.equal(pref.updated_at, '2026-01-02T03:04:05.000Z');
}

function assertMigratedToken(targetDb: Database) {
  const token = requireRow(
    targetDb,
    `SELECT id, name, endpoint_type, endpoint_id, profile, token_hash, token_prefix,
              scopes, tool_scope, rate_limit, expires_at, last_used_at, enabled, revoked_at,
              created_at
         FROM mcp_tokens`,
  );
  assert.equal(token.id, 1);
  assert.equal(token.name, 'Fixture Token');
  assert.equal(token.endpoint_type, 'resource');
  assert.equal(token.endpoint_id, 0);
  assert.equal(token.profile, 'readonly');
  assert.equal(token.token_hash, sha256Text('fixture-mcp-token-sentinel'));
  assert.equal(token.token_prefix, 'fixt');
  assert.equal(token.scopes, 'read');
  assert.equal(token.tool_scope, '["fixture_tool"]');
  assert.equal(token.rate_limit, 60);
  assert.equal(token.expires_at, null);
  assert.equal(token.last_used_at, null);
  assert.equal(token.enabled, 1);
  assert.equal(token.revoked_at, null);
  assert.equal(token.created_at, '2026-01-01T00:00:00.000Z');
}

function assertMigratedAggregation(targetDb: Database, fixture: Fixture) {
  const aggregation = requireRow(
    targetDb,
    'SELECT id, name, slug, enabled, expires_at, created_at, updated_at FROM mcp_aggregations',
  );
  assert.equal(aggregation.id, 1);
  assert.equal(aggregation.name, 'Fixture MCP Aggregation');
  assert.equal(aggregation.slug, 'fixture-mcp-aggregation');
  assert.equal(aggregation.enabled, 1);
  assert.equal(aggregation.expires_at, null);

  const member = targetDb
    .prepare(
      `SELECT id, aggregation_id, name, slug, transport, config_cipher, host, enabled,
              last_check_status, created_at, updated_at
         FROM mcp_aggregation_servers`,
    )
    .get() as MemberRow;
  assert.equal(member.id, 1);
  assert.equal(member.aggregation_id, 1);
  assert.equal(member.name, 'Fixture Member');
  assert.equal(member.slug, 'fixture-member');
  assert.equal(member.transport, 'stdio');
  assert.equal(member.host, '');
  assert.equal(member.enabled, 1);
  assert.equal(member.last_check_status, '');
  assert.equal(
    decryptCiphertext(fixture.key, member.config_cipher),
    '{"command":"fixture-member"}',
  );

  const aggregationTool = requireRow(
    targetDb,
    'SELECT aggregation_id, server_id, tool_name, enabled FROM mcp_aggregation_tools',
  );
  assert.equal(aggregationTool.aggregation_id, 1);
  assert.equal(aggregationTool.server_id, 1);
  assert.equal(aggregationTool.tool_name, 'fixture_tool');
  assert.equal(aggregationTool.enabled, 1);
}

function assertMigratedDerived(targetDb: Database, fixture: Fixture) {
  // 派生表重置 + 旧迁移 marker 不复制，其余 settings 正常复制。
  assert.equal(tableCount(targetDb, 'mcp_tool_cache'), 0);
  assert.equal(
    targetDb.prepare('SELECT value FROM settings WHERE key = ?').get('mcp_schema_version'),
    undefined,
  );
  assert.equal(
    (targetDb.prepare('SELECT value FROM settings WHERE key = ?').get('theme') as { value: string })
      .value,
    'dark',
  );
  assert.equal(
    decryptCiphertext(
      fixture.key,
      (
        targetDb.prepare('SELECT value FROM settings WHERE key = ?').get('ai_api_key') as {
          value: string;
        }
      ).value,
    ),
    'fixture-ai-api-key-sentinel',
  );
  assert.equal(
    decryptCiphertext(
      fixture.key,
      (
        targetDb
          .prepare('SELECT value FROM settings WHERE key = ?')
          .get('monitor_status_page_token_cipher') as { value: string }
      ).value,
    ),
    'fixture-status-page-token',
  );
}

test('B5b-AC-08：2.10.2 迁移保留 8 张 mcp 资产表、重置缓存与 marker、密文可解', (t: TestContext) => {
  const { fixture, targetDb, fixtureDb } = migrateFixture(t);
  assert.equal(listTables(targetDb).length, FULL_CHAIN_TABLE_COUNT);
  assert.equal(requireRow(targetDb, 'PRAGMA integrity_check').integrity_check, 'ok');

  // 8 张 copy 表计数与源一致。
  assert.deepEqual(copyTableCounts(targetDb), copyTableCounts(fixtureDb));

  assertMigratedServer(targetDb, fixture);
  assertMigratedProfiles(targetDb);
  assertMigratedToken(targetDb);
  assertMigratedAggregation(targetDb, fixture);
  assertMigratedDerived(targetDb, fixture);
});

function assertSeededProfiles(ctx: Context) {
  const profileKeys = ctx.db
    .prepare('SELECT key FROM mcp_profiles ORDER BY id')
    .all()
    .map((row) => String(row.key));
  assert.deepEqual(profileKeys, ['readonly', 'builder', 'full', 'admin']);
  const profileCount = tableCount(ctx.db, 'mcp_profiles');
  const profileToolCount = tableCount(ctx.db, 'mcp_profile_tools');
  assert.equal(profileCount, 4);
  assert.ok(profileToolCount > 0);
  return { profileCount, profileToolCount };
}

async function assertReseedIdempotent(
  ctx: Context,
  { profileCount, profileToolCount }: { profileCount: number; profileToolCount: number },
) {
  // 重复 buildApp：INSERT OR IGNORE 不得重复行或覆盖已有内容。
  ctx.db.prepare('UPDATE mcp_profiles SET name = ? WHERE key = ?').run('自定义只读', 'readonly');
  const sampleTool = requireRow(
    ctx.db,
    'SELECT tool_name FROM mcp_profile_tools WHERE profile_key = ? ORDER BY tool_name LIMIT 1',
    'readonly',
  ).tool_name;
  ctx.db
    .prepare('UPDATE mcp_profile_tools SET enabled = 0 WHERE profile_key = ? AND tool_name = ?')
    .run('readonly', sampleTool);

  const secondApp = await buildApp({
    db: ctx.db,
    dataDir: ctx.dir,
    internalErrorSink: () => {},
  });
  try {
    assert.equal(tableCount(ctx.db, 'mcp_profiles'), profileCount);
    assert.equal(tableCount(ctx.db, 'mcp_profile_tools'), profileToolCount);
    assert.equal(
      requireRow(ctx.db, 'SELECT name FROM mcp_profiles WHERE key = ?', 'readonly').name,
      '只读',
      '内置 Profile 名称同步到当前定义',
    );
    assert.equal(
      requireRow(
        ctx.db,
        'SELECT enabled FROM mcp_profile_tools WHERE profile_key = ? AND tool_name = ?',
        'readonly',
        sampleTool,
      ).enabled,
      0,
    );
  } finally {
    await secondApp.close?.();
  }
}

async function assertBuiltinVirtualServer(ctx: Context) {
  // 内置 id=0 只存在于视图，不落 mcp_servers 物理行。
  assert.equal(tableCount(ctx.db, 'mcp_servers'), 0, '内置端点不应写入 mcp_servers 物理行');
  const list = await ctx.request('GET', '/api/v1/mcp/servers');
  assert.equal(list.status, 200);
  // B6a 01 §3：data 只含外部项，内置项在 meta.builtin。
  const builtin = list.json.meta.builtin;
  assert.equal(builtin.id, 0);
  assert.equal(
    list.json.data.some((item: { id: number }) => item.id === 0),
    false,
  );
  assert.equal(builtin.builtin, true);
  assert.equal(builtin.slug, 'subdeck');
  assert.equal(tableCount(ctx.db, 'mcp_servers'), 0);
}

async function assertBuiltinToggle(ctx: Context) {
  // settings 默认生效值为 '1'；PUT 关闭/开启可切回。
  assert.equal(requireServices(ctx).b5b.admin.setting('mcp_builtin_enabled', '1'), '1');
  assert.equal(requireServices(ctx).b5b.admin.builtinConfig.getMcpBuiltinEnabled(), true);

  const off = await ctx.request('PUT', '/api/v1/mcp/servers/0', { body: { enabled: false } });
  assert.equal(off.status, 200);
  assert.equal(off.json.data.server.enabled, false);
  assert.equal(
    requireRow(ctx.db, 'SELECT value FROM settings WHERE key = ?', 'mcp_builtin_enabled').value,
    '0',
  );
  assert.equal(requireServices(ctx).b5b.admin.builtinConfig.getMcpBuiltinEnabled(), false);

  const on = await ctx.request('PUT', '/api/v1/mcp/servers/0', { body: { enabled: true } });
  assert.equal(on.status, 200);
  assert.equal(on.json.data.server.enabled, true);
  assert.equal(
    requireRow(ctx.db, 'SELECT value FROM settings WHERE key = ?', 'mcp_builtin_enabled').value,
    '1',
  );
  assert.equal(requireServices(ctx).b5b.admin.builtinConfig.getMcpBuiltinEnabled(), true);
}

test('B5b-AC-08：内置 Profile 播种幂等、id=0 不落盘、内置开关默认与切换', async (t) => {
  const ctx = (await createB5bApp({ withAdmin: true })) as Context;
  t.after(() => closeB5b(ctx));

  const counts = assertSeededProfiles(ctx);
  await assertReseedIdempotent(ctx, counts);
  await assertBuiltinVirtualServer(ctx);
  await assertBuiltinToggle(ctx);
});

function seedLegacyProfileState(db: ReturnType<typeof initDb>['db']) {
  const stamp = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO mcp_profiles (key, name, description, readonly, created_at, updated_at)
     VALUES ('builder', ?, ?, 0, ?, ?)`,
  ).run('旧构建', '旧描述', stamp, stamp);
  db.prepare(
    `INSERT INTO mcp_profile_tools (profile_key, tool_name, enabled)
     VALUES ('builder', 'web_search', 1), ('readonly', 'web_search', 1),
            ('builder', 'list_resources', 0)`,
  ).run();
  db.prepare(
    `INSERT INTO mcp_tool_prefs (server_id, tool_name, enabled, updated_at)
     VALUES (0, 'web_search', 1, ?), (0, 'list_resources', 0, ?),
            (0, 'category:content', 1, ?), (5, 'web_search', 1, ?)`,
  ).run(stamp, stamp, stamp, stamp);
}

function assertProfileDefinitionsSynced(db: ReturnType<typeof initDb>['db']) {
  const builder = requireRow(
    db,
    "SELECT name, description, readonly FROM mcp_profiles WHERE key = 'builder'",
  );
  assert.equal(builder.name, '构建');
  assert.equal(builder.description, '读取数据，并允许抓取网页、探测与实测。');
  assert.equal(builder.readonly, 1);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM mcp_profiles WHERE key = 'builder'").get()?.n,
    1,
    '重复 ensureProfiles 不新增行',
  );
  const builderTools = (
    db
      .prepare('SELECT tool_name FROM mcp_profile_tools WHERE profile_key = ?')
      .all('builder') as Array<{ tool_name: string }>
  ).map((row) => row.tool_name);
  assert.equal(builderTools.includes('web_search'), false, 'builder 残留 web_search 必须清理');
  assert.equal(
    db
      .prepare(
        "SELECT tool_name FROM mcp_profile_tools WHERE profile_key = 'readonly' AND tool_name = 'web_search'",
      )
      .get(),
    undefined,
    'readonly 残留 web_search 必须清理',
  );
  assert.equal(
    Number(
      db.prepare("SELECT COUNT(*) AS n FROM mcp_profile_tools WHERE profile_key = 'builder'").get()
        ?.n,
    ),
    21,
  );
  assert.equal(
    Number(
      db.prepare("SELECT COUNT(*) AS n FROM mcp_profile_tools WHERE profile_key = 'readonly'").get()
        ?.n,
    ),
    12,
  );
  assert.equal(
    (
      db
        .prepare(
          "SELECT enabled FROM mcp_profile_tools WHERE profile_key = 'builder' AND tool_name = 'list_resources'",
        )
        .get() as { enabled: number }
    ).enabled,
    0,
    '已有开关状态保留',
  );
}

function assertProfilePrefsPreserved(db: ReturnType<typeof initDb>['db']) {
  const prefs = db
    .prepare(
      'SELECT server_id, tool_name, enabled FROM mcp_tool_prefs ORDER BY server_id, tool_name',
    )
    .all() as Array<{ server_id: number; tool_name: string; enabled: number }>;
  assert.equal(
    prefs.some((row) => row.server_id === 0 && row.tool_name === 'web_search'),
    false,
    '内置 web_search 偏好清理',
  );
  assert.deepEqual(
    { ...prefs.find((row) => row.server_id === 5 && row.tool_name === 'web_search') },
    { server_id: 5, tool_name: 'web_search', enabled: 1 },
    '其他对象偏好不得误删',
  );
  assert.deepEqual(
    { ...prefs.find((row) => row.server_id === 0 && row.tool_name === 'category:content') },
    { server_id: 0, tool_name: 'category:content', enabled: 1 },
    '分类偏好不得误删',
  );
  assert.deepEqual(
    { ...prefs.find((row) => row.server_id === 0 && row.tool_name === 'list_resources') },
    { server_id: 0, tool_name: 'list_resources', enabled: 0 },
    '其他工具偏好保留',
  );
}

test('A6：ensureProfiles 同步内置 Profile 定义并清理已移除工具残留', (t: TestContext) => {
  const dir = makeTempDir(t, 'subdeck-b5b-profile-sync-');
  const { db } = initDb({ dataDir: dir });
  t.after(() => db.close());
  seedLegacyProfileState(db);
  const settingReads: string[] = [];
  const settings: Record<string, string> = {
    web_search_provider: 'searxng',
    web_search_endpoint: 'https://search.example.test',
  };
  const service = createBuiltinService({
    db,
    getSetting: (key: string, fallback?: unknown) => {
      settingReads.push(key);
      return settings[key] ?? fallback;
    },
    clock: () => Date.parse('2026-12-16T00:00:00.000Z'),
    toolRegistry: AI_TOOL_REGISTRY,
  });
  service.ensureProfiles();
  service.ensureProfiles();
  assertProfileDefinitionsSynced(db);
  assertProfilePrefsPreserved(db);
  assert.equal(
    service.toolDependencyStatus({ name: 'web_search', category: 'content', risk: 'network' })
      .available,
    true,
  );
  assert.equal(
    settingReads.some((key) => key === 'web_search_provider' || key === 'web_search_endpoint'),
    false,
    '历史搜索设置不得读取',
  );
  assert.equal(
    service.getEffectiveTools({ profile: 'builder' }).some((tool) => tool.name === 'web_search'),
    false,
  );
  assert.equal(service.getEffectiveTools({ profile: 'builder' }).length, 20);
  assert.equal(service.getEffectiveTools({ profile: 'readonly' }).length, 11);
});

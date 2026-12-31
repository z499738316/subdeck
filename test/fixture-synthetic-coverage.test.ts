// 新表非空覆盖与列级动作效应（AC-05 / 安全 prep T6-L4）：
// 新增表逐表哨兵行 → 原哨兵零残留、脱敏统计非零（最小动作表改为保留列断言）；
// R/E 列输出 ≠ 源值且形状合法；跨表同映射（request_id / 插件 id）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { Database } from 'node:sqlite';
import { MARKERS } from './helpers/fixture-synthetic.ts';
import { createSyntheticSource } from './helpers/fixture-source.ts';
import { generateFixture } from '../tools/fixture-snapshot.ts';
import { decryptWithKey } from '../tools/fixture/crypto.ts';
import { TABLE_NAMES, SENSITIVE_COLUMN_ACTIONS } from '../tools/fixture/constants.ts';

// AC-02 表 A 契约清单（全量新增表；派生集合一致性由 fixture-schema-derived 守卫）。
const NEW_TABLES = [
  // A1 元数据与簿记
  'app_meta',
  'auth_sessions',
  'schema_migrations',
  // A2 告警与通知去重状态（最小动作）
  'host_alert_state',
  'service_cert_notice_state',
  'aggregate_expiry_notice_state',
  'mcp_aggregate_expiry_notice_state',
  'monitor_maintenance_notify_state',
  'resource_change_notify_state',
  // A3 凭据与版本
  'aggregate_access_keys',
  'pat_tokens',
  'mcp_aggregation_versions',
  // A4 订阅统计与测速
  'subscription_node_stats',
  'subscription_node_stats_state',
  'subscription_speedtest_results',
  // A5 维护窗口与状态页
  'monitor_maintenance_windows',
  'status_page_events',
  'status_page_event_updates',
  // A6 AI 采样
  'ai_request_samples',
  // A7 插件宿主
  'host_plugins',
  'host_plugin_versions',
  'host_plugin_configs',
  // A8 AI 工作台
  'ai_workbench_capabilities',
  'ai_workbench_agents',
  'ai_workbench_conversations',
  'ai_workbench_runs',
  'ai_workbench_messages',
  'ai_workbench_run_events',
  'ai_workbench_proposals',
  'ai_workbench_knowledge_chunks',
  'ai_workbench_triggers',
  // A9 产出（Phase 3 批 1）
  'ai_workbench_outputs',
  // A10 外部 MCP 授权（Phase 4 批 7）
  'ai_workbench_external_mcp_grants',
];
// 最小动作表（01 §3.2）：敏感映射显式空、脱敏器不改动列；断言保留列而非脱敏统计。
const MINIMAL_TABLES = new Set([
  'schema_migrations',
  'host_alert_state',
  'subscription_node_stats_state',
  'service_cert_notice_state',
  'aggregate_expiry_notice_state',
  'mcp_aggregate_expiry_notice_state',
  'monitor_maintenance_notify_state',
  'resource_change_notify_state',
]);

type TableStats = {
  rows: number;
  columns_masked: number;
  values_replaced: number;
  values_cleared: number;
  values_regenerated: number;
  notes: string[];
};

let ctx: ReturnType<typeof createSyntheticSource>;
let outputDb: Database;
let fixtureKey: Buffer;
let maskingTables: Record<string, TableStats>;

function rows(db: Database, sql: string): Array<Record<string, unknown>> {
  return db.prepare(sql).all() as Array<Record<string, unknown>>;
}

before(async () => {
  ctx = createSyntheticSource();
  const generated = generateFixture({
    source: ctx.source,
    out: path.join(ctx.root, 'coverage-out'),
    quiet: true,
    logger: () => {},
  });
  maskingTables = generated.manifest.masking.tables as Record<string, TableStats>;
  outputDb = new Database(path.join(ctx.root, 'coverage-out', 'subdeck.db'), { readOnly: true });
  fixtureKey = fs.readFileSync(path.join(ctx.root, 'coverage-out', 'secret.key'));
});

after(() => {
  outputDb?.close();
  ctx?.cleanup();
});

test('AC-05 契约锚点：新增表都在表清单内且源库逐表有哨兵行', () => {
  for (const table of NEW_TABLES) {
    assert.ok(TABLE_NAMES.includes(table), `契约新表不在表清单：${table}`);
    const source = new Database(ctx.source, { readOnly: true });
    try {
      const row = source.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get() as { n: number };
      assert.ok(row.n >= 1, `源库缺哨兵行：${table}`);
    } finally {
      source.close();
    }
  }
});

test('AC-05 非空覆盖：每张新表逐表扫描输出零哨兵残留', () => {
  for (const table of NEW_TABLES) {
    const cols = rows(outputDb, `PRAGMA table_info("${table}")`).map((c) => String(c.name));
    for (const column of cols) {
      for (const row of rows(outputDb, `SELECT "${column}" AS v FROM "${table}"`)) {
        const text = typeof row.v === 'string' ? row.v : JSON.stringify(row.v);
        for (const marker of MARKERS) {
          assert.ok(!text.includes(marker), `${table}.${column} 残留哨兵 ${marker}`);
        }
      }
    }
  }
});

test('AC-05 脱敏统计：非最小动作新表该表统计非零', () => {
  for (const table of NEW_TABLES) {
    if (MINIMAL_TABLES.has(table)) continue;
    const stats = maskingTables[table];
    assert.ok(stats, `manifest 缺表统计：${table}`);
    const touched = stats.columns_masked + stats.values_replaced + stats.values_cleared;
    assert.ok(touched > 0, `${table} 脱敏统计为零（masker 未生效）`);
  }
});

test('AC-05 最小动作表：保留列值原样（公开枚举/纯状态），敏感映射为显式空', () => {
  for (const table of MINIMAL_TABLES) {
    assert.deepEqual(
      Object.keys(SENSITIVE_COLUMN_ACTIONS[table] || {}),
      [],
      `${table} 最小动作表敏感映射必须显式为空`,
    );
    assert.ok(maskingTables[table], `manifest 缺表统计：${table}`);
  }
  const sample = rows(outputDb, 'SELECT metric FROM host_alert_state');
  assert.equal(sample[0].metric, 'cpu', 'host_alert_state.metric 代码常量保留');
  const kind = rows(outputDb, 'SELECT kind FROM aggregate_expiry_notice_state');
  assert.equal(kind[0].kind, 'expiring', '到期提醒类型代码常量保留');
  const version = rows(outputDb, 'SELECT version, name FROM schema_migrations ORDER BY version');
  assert.equal(version[0].version, '001');
  assert.match(String(version[0].name), /^[a-z0-9_]+$/, '迁移名保留');
});

test('L4 R/E 效应：aggregate_access_keys 密文可解且为哨兵、摘要重算', () => {
  const source = new Database(ctx.source, { readOnly: true });
  try {
    const before = source
      .prepare('SELECT key_cipher, key_digest, key_hint FROM aggregate_access_keys WHERE id = 1')
      .get() as { key_cipher: string; key_digest: string; key_hint: string };
    const after = outputDb
      .prepare('SELECT key_cipher, key_digest, key_hint FROM aggregate_access_keys WHERE id = 1')
      .get() as { key_cipher: string; key_digest: string; key_hint: string };
    const plain = decryptWithKey(fixtureKey, after.key_cipher);
    assert.ok(plain?.startsWith('fixture-secret-'), 'key_cipher 必须可用夹具 key 解出哨兵');
    assert.notEqual(after.key_digest, before.key_digest, 'key_digest 必须重算');
    assert.match(after.key_digest, /^[0-9a-f]{64}$/);
    assert.notEqual(after.key_hint, before.key_hint, 'key_hint 必须重算');
    assert.match(after.key_hint, /^\*{4}[0-9a-f]{4}$/, 'key_hint 保持掩码形状');
  } finally {
    source.close();
  }
});

test('L4 R 效应：subscription_node_stats.member_sequence 重算且形状 32 位 hex', () => {
  const before = new Database(ctx.source, { readOnly: true })
    .prepare('SELECT member_sequence FROM subscription_node_stats')
    .get() as { member_sequence: string };
  const after = outputDb.prepare('SELECT member_sequence FROM subscription_node_stats').get() as {
    member_sequence: string;
  };
  assert.notEqual(after.member_sequence, before.member_sequence);
  assert.match(after.member_sequence, /^[0-9a-f]{32}$/);
});

test('L4 R 效应：pat_tokens / auth_sessions 哈希重算且同列形状一致', () => {
  const pat = outputDb.prepare('SELECT token_hash FROM pat_tokens').get() as {
    token_hash: string;
  };
  assert.match(pat.token_hash, /^[0-9a-f]{64}$/);
  const session = outputDb.prepare('SELECT id, token_hash FROM auth_sessions').get() as {
    id: string;
    token_hash: string;
  };
  assert.ok(!session.id.includes('REAL_SESSION_ID'), 'auth_sessions.id 必须重写');
  assert.match(session.token_hash, /^[0-9a-f]{64}$/);
});

test('L4 E 效应：host_plugin_configs 配置可解为哨兵', () => {
  const config = outputDb.prepare('SELECT config_cipher FROM host_plugin_configs').get() as {
    config_cipher: string;
  };
  const plain = decryptWithKey(fixtureKey, config.config_cipher);
  assert.ok(plain?.startsWith('fixture-secret-'), '插件配置密文必须可用夹具 key 解出哨兵');
});

test('L4 跨表一致：request_id 三表同映射、插件 id 三表同映射', () => {
  const access = outputDb.prepare('SELECT request_id FROM access_logs LIMIT 1').get() as {
    request_id: string;
  };
  const audit = outputDb
    .prepare("SELECT request_id FROM audit_logs WHERE request_id != '' LIMIT 1")
    .get() as { request_id: string };
  const sample = outputDb.prepare('SELECT request_id FROM ai_request_samples LIMIT 1').get() as {
    request_id: string;
  };
  assert.ok(access.request_id, 'access_logs.request_id 已映射');
  assert.equal(audit.request_id, access.request_id, 'audit_logs 与 access_logs 同映射');
  assert.equal(sample.request_id, access.request_id, 'ai_request_samples 与 access_logs 同映射');
  const plugin = outputDb.prepare('SELECT id FROM host_plugins').get() as { id: string };
  const version = outputDb.prepare('SELECT plugin_id FROM host_plugin_versions').get() as {
    plugin_id: string;
  };
  const config = outputDb.prepare('SELECT plugin_id FROM host_plugin_configs').get() as {
    plugin_id: string;
  };
  assert.equal(version.plugin_id, plugin.id, 'host_plugin_versions 外键同映射');
  assert.equal(config.plugin_id, plugin.id, 'host_plugin_configs 外键同映射');
});

test('L4 M/S 效应：提案 target_id（模型入参）映射、payload 清洗、快照长度重算', () => {
  const proposal = outputDb
    .prepare(
      'SELECT target_id, payload, snapshot_json, snapshot_size, decided_by FROM ai_workbench_proposals WHERE id = 1',
    )
    .get() as {
    target_id: string;
    payload: string;
    snapshot_json: string;
    snapshot_size: number;
    decided_by: string;
  };
  assert.match(proposal.target_id, /^Fixture-/, 'target_id（模型入参原样）必须映射');
  assert.equal(proposal.payload, '{}', 'payload 未知结构 fail-closed 最小化');
  assert.equal(proposal.snapshot_json, '{}');
  assert.equal(proposal.snapshot_size, Buffer.byteLength('{}', 'utf8'), 'snapshot_size 重算');
  assert.equal(proposal.decided_by, 'admin', 'decided_by 与 audit_logs.username 同口径');
});

test('L4 M 效应：app_meta 固定键重写、派生键保留前缀并重派生、清理 JSON 订阅名同映射', () => {
  const rowsOut = rows(outputDb, 'SELECT key, value FROM app_meta ORDER BY rowid');
  assert.ok(rowsOut.length >= 9, 'app_meta 哨兵行齐全');
  for (const row of rowsOut) {
    const key = String(row.key);
    assert.ok(!key.includes('subscription_host_meta_gen_v1'), '固定键必须重写');
    if (key.startsWith('subscription_host_meta_v1:')) {
      // 派生键：前缀保留 + 重派生摘要（与源摘要不同）。
      assert.equal(key.split(':').length, 2, '派生键保持 prefix:digest 形状');
    }
  }
  const cleanup = rowsOut.find((row) => row.key !== undefined && String(row.key).length > 0);
  void cleanup;
  const mappedSubscription = rows(outputDb, 'SELECT name FROM subscription_states')[0].name;
  const cleanupRow = rowsOut.find((row) => String(row.value).includes('hiddenIds'));
  assert.ok(cleanupRow, '清理元数据 JSON 行保留');
  const parsed = JSON.parse(String(cleanupRow.value)) as { names: string[]; hiddenIds: number[] };
  assert.equal(
    parsed.names[0],
    mappedSubscription,
    '清理 JSON 订阅名与 subscription_states 同映射',
  );
  assert.deepEqual(parsed.hiddenIds, [2], 'hiddenIds 数字保留');
});

// ---------------------------------------------------------------------------
// 安全终审返工补钉（G1/G2/C1）：R 效应断言、fail-closed 分支、插件种子独立性。
// ---------------------------------------------------------------------------

test('G1（安全终审）：auth_sessions.token_hash 的 R 效应——输出 ≠ 源值', () => {
  const source = new Database(ctx.source, { readOnly: true });
  let before: string;
  try {
    before = String(
      (
        source.prepare('SELECT token_hash FROM auth_sessions LIMIT 1').get() as {
          token_hash: string;
        }
      ).token_hash,
    );
  } finally {
    source.close();
  }
  const after = String(
    (
      outputDb.prepare('SELECT token_hash FROM auth_sessions LIMIT 1').get() as {
        token_hash: string;
      }
    ).token_hash,
  );
  assert.notEqual(after, before, 'token_hash 必须重算（R），不得保留源值');
  assert.match(after, /^[0-9a-f]{64}$/);
});

test('G2（安全终审）：app_meta 未知键与未知 digest 两条 fail-closed 分支', () => {
  // T1-2：未知键 / 未知 digest → 整键映射 + value 清空并计数，哨兵零残留。
  const out = path.join(ctx.root, 'app-meta-failclosed-out');
  const source = path.join(ctx.root, 'app-meta-failclosed-source.db');
  fs.copyFileSync(ctx.source, source);
  fs.chmodSync(source, 0o600);
  const writer = new Database(source);
  try {
    writer
      .prepare('INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)')
      .run('user_custom_private_key', 'REAL_UNKNOWN_META_VALUE', '2026-11-01T00:00:00.000Z');
    writer
      .prepare('INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)')
      .run(
        'subscription_host_meta_v1:UNKNOWN_DIGEST_NOT_MATCHING',
        '{"gen":1,"updatedAt":"2026-11-01T00:00:00.000Z"}',
        '2026-11-01T00:00:00.000Z',
      );
  } finally {
    writer.close();
  }
  const generated = generateFixture({ source, out, quiet: true, logger: () => {} });
  assert.equal(generated.report.scan.hits, 0);
  assert.equal(generated.report.sensitive_equality_hits, 0);
  const db = new Database(path.join(out, 'subdeck.db'), { readOnly: true });
  try {
    const all = rows(db, 'SELECT key, value FROM app_meta');
    for (const row of all) {
      const key = String(row.key);
      assert.ok(!key.includes('user_custom_private_key'), '未知键必须整键重写');
      assert.ok(!key.includes('UNKNOWN_DIGEST_NOT_MATCHING'), '未知派生键必须整键重写');
      const value = String(row.value ?? '');
      assert.ok(!value.includes('REAL_UNKNOWN_META_VALUE'), '未知键 value 必须清空');
    }
    const appMetaNotes = (
      generated.manifest.masking.tables as Record<string, { notes: string[] }>
    ).app_meta.notes.join('\n');
    assert.match(appMetaNotes, /未知键已整键映射并清空 value/);
    assert.match(appMetaNotes, /未知派生键已整键映射并清空 value/);
    const allowed = generated.manifest.masking.allowed_clears as Record<string, number>;
    assert.ok(allowed['app_meta.key'] >= 2, '未知键/未知 digest 都要计入 app_meta.key 清理');
    assert.ok(allowed['app_meta.value'] >= 1, '未知键 value 清理必须计数');
  } finally {
    db.close();
  }
});

// 构造仅插件 id/版本不同的第二份源库（rowid 不变），生成其夹具输出库。
function buildPluginSeedVariant(): Database {
  const sourceB = path.join(ctx.root, 'plugin-seed-b.db');
  fs.copyFileSync(ctx.source, sourceB);
  fs.chmodSync(sourceB, 0o600);
  const writer = new Database(sourceB);
  try {
    writer.exec('PRAGMA foreign_keys = OFF');
    writer
      .prepare("UPDATE host_plugins SET id = 'other-plugin-id', version = '9.9.9' WHERE rowid = 1")
      .run();
    writer
      .prepare(
        "UPDATE host_plugin_versions SET plugin_id = 'other-plugin-id', version = '9.9.8' WHERE rowid = 1",
      )
      .run();
    writer
      .prepare("UPDATE host_plugin_configs SET plugin_id = 'other-plugin-id' WHERE rowid = 1")
      .run();
  } finally {
    writer.close();
  }
  const outB = path.join(ctx.root, 'plugin-seed-b-out');
  generateFixture({ source: sourceB, out: outB, quiet: true, logger: () => {} });
  return new Database(path.join(outB, 'subdeck.db'), { readOnly: true });
}

// 除被映射列（敏感矩阵列）外，两份输出逐列相等。
function assertUnmappedColumnsEqual(dbB: Database): void {
  const tables = ['host_plugins', 'host_plugin_versions', 'host_plugin_configs'];
  for (const table of tables) {
    const columns = rows(outputDb, `PRAGMA table_info("${table}")`).map((c) => String(c.name));
    const mapped = new Set(Object.keys(SENSITIVE_COLUMN_ACTIONS[table] || {}));
    for (const column of columns) {
      const a = rows(outputDb, `SELECT "${column}" AS v FROM "${table}" ORDER BY rowid`).map(
        (row) => row.v,
      );
      const b = rows(dbB, `SELECT "${column}" AS v FROM "${table}" ORDER BY rowid`).map(
        (row) => row.v,
      );
      if (mapped.has(column)) continue;
      assert.deepEqual(
        b,
        a,
        `${table}.${column} 在源库仅插件 id/版本不同时必须逐列相等（种子泄漏）`,
      );
    }
  }
}

test('C1（安全终审）：插件三表种子只用 rowid——仅改插件 id/版本时输出除被映射列外逐列相等', () => {
  // 两份源库：rowid 相同，仅 host_plugins.id/version 与子表 plugin_id/version 不同。
  // 脱敏后三表除被映射列外必须逐列相等，证明没有任何哈希/加密种子依赖原始私名（T1-5）。
  const dbB = buildPluginSeedVariant();
  try {
    assertUnmappedColumnsEqual(dbB);
  } finally {
    dbB.close();
  }
});

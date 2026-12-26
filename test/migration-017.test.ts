/*
 * 迁移 017（ai_workbench_runtime，AC-02 / 安全 prep T10-01 / T10-03）：
 * - 空库全链：applied 含 017、五张新表存在且除 agents（恰 6 内置角色）外 0 行；
 * - 存量库（016 形态）增量：只应用 017，既有数据零变化；
 * - 幂等：applied=0 / skipped=全链，agents 仍 6 行；
 * - 回滚演练：造回 016 形态，差集恰为 017 对象（5 表 + 索引 + UNIQUE 自动索引）；
 * - 外键只在新表之间；runs 无触发器两列；CHECK 反例；探针行兼容。
 * 一律临时 DATA_DIR（700），不碰仓库 data/。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  MIGRATION_COUNT,
  MIGRATION_LATEST,
  FULL_CHAIN_TABLES,
  FULL_CHAIN_TABLE_COUNT,
  tablesAt,
} from './helpers/structure-baseline.ts';

const NEW_TABLES = [
  'ai_workbench_agents',
  'ai_workbench_conversations',
  'ai_workbench_runs',
  'ai_workbench_messages',
  'ai_workbench_run_events',
];
const BUILTIN_NAMES = ['值班诊断员', '配置师', '预算管家', '事故复盘员', '安全审计员', '通用助手'];

function tempDataDir(t: { after(fn: () => unknown): unknown }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-migration-017-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

type Db = ReturnType<typeof initDb>['db'];

/** 全对象清单（含 sqlite_autoindex_*），供回滚差集逐项比对。 */
function allObjects(db: Db): string[] {
  const rows = db
    .prepare('SELECT type, name FROM sqlite_master ORDER BY type, name')
    .all() as Array<{ type: string; name: string }>;
  return rows.map((row) => `${row.type}:${row.name}`);
}

function builtinAgents(db: Db): string[] {
  const rows = db.prepare('SELECT name FROM ai_workbench_agents ORDER BY name').all() as Array<{
    name: string;
  }>;
  return rows.map((row) => row.name);
}

const TOOL_WHITELIST = [
  'list_resources',
  'get_resource',
  'list_aggregates',
  'get_aggregate',
  'list_subscriptions',
  'get_subscription',
  'list_hosts',
  'list_monitors',
  'get_access_summary',
  'get_access_attribution',
  'query_audit_logs',
  'get_ai_usage',
  'get_traffic_stats',
  'list_check_runs',
  'list_status_events',
  'list_maintenance_windows',
];

/** 六角色逐行断言：builtin、工具策略显式且在首批清单内、诊断类预算下限、提示词卫生。 */
function assertBuiltinAgents(db: Db): void {
  const rows = db
    .prepare(
      'SELECT name, builtin, tool_policy, budget_policy, system_prompt FROM ai_workbench_agents',
    )
    .all() as Array<{
    name: string;
    builtin: number;
    tool_policy: string;
    budget_policy: string;
    system_prompt: string;
  }>;
  for (const row of rows) {
    assert.equal(row.builtin, 1);
    const tools = JSON.parse(row.tool_policy) as string[];
    assert.ok(Array.isArray(tools) && tools.length > 0, `${row.name} 工具策略显式列出`);
    for (const tool of tools) {
      assert.ok(TOOL_WHITELIST.includes(tool), `${row.name} 工具 ${tool} 在首批清单内`);
    }
    const budget = JSON.parse(row.budget_policy) as Record<string, number>;
    if (row.name === '值班诊断员' || row.name === '事故复盘员') {
      assert.ok(budget.rounds >= 10 && budget.toolCalls >= 20 && budget.durationSeconds >= 240);
    }
    assert.ok(!/\/api\/v1|cookie|secret|token/i.test(row.system_prompt), '提示词过卫生');
  }
}

/** 回滚演练：造回 016 形态 → 差集恰为 017 的 15 个对象。 */
function assertRollbackDiff(beforeObjects: string[], dataDir: string): void {
  const manual = initDb({ dataDir });
  try {
    for (const name of [
      'ai_workbench_run_events',
      'ai_workbench_messages',
      'ai_workbench_runs',
      'ai_workbench_conversations',
      'ai_workbench_agents',
    ]) {
      manual.db.exec(`DROP TABLE ${name}`);
    }
    manual.db.prepare("DELETE FROM schema_migrations WHERE version = '017'").run();
    const after = allObjects(manual.db);
    const missing = beforeObjects.filter((item) => !after.includes(item));
    // 差集恰为 017 的 15 个对象：5 表 + 8 具名索引 + 2 个 UNIQUE 自动索引（全对象清单）。
    assert.equal(missing.length, 15, `017 对象恰 15 项（实际 ${missing.length}）`);
    assert.ok(
      missing.every((item) => item.includes('ai_workbench')),
      '差集只含 017 对象',
    );
    assert.deepEqual(
      [...missing].sort(),
      [
        'index:idx_ai_workbench_conversations_last',
        'index:idx_ai_workbench_messages_conversation',
        'index:idx_ai_workbench_messages_run',
        'index:idx_ai_workbench_runs_agent',
        'index:idx_ai_workbench_runs_conversation',
        'index:idx_ai_workbench_run_events_run',
        'index:idx_ai_workbench_runs_status',
        'index:uq_ai_workbench_runs_conversation_running',
        'index:sqlite_autoindex_ai_workbench_agents_1',
        'index:sqlite_autoindex_ai_workbench_run_events_1',
        'table:ai_workbench_agents',
        'table:ai_workbench_conversations',
        'table:ai_workbench_messages',
        'table:ai_workbench_run_events',
        'table:ai_workbench_runs',
      ].sort(),
    );
    for (const name of NEW_TABLES) {
      assert.ok(!after.includes(`table:${name}`), `回滚后 ${name} 不存在`);
    }
  } finally {
    manual.db.close();
  }
}

/** CHECK 反例：枚举列与布尔列的非法值一律被拒。 */
function assertCheckCounterExamples(db: Db): void {
  const cases = [
    "INSERT INTO ai_workbench_runs (id, conversation_id, input, status, created_at) VALUES (2, 1, 'x', 'queued', 0)",
    "INSERT INTO ai_workbench_runs (id, conversation_id, input, agent_reason, created_at) VALUES (3, 1, 'x', 'manual', 0)",
    "INSERT INTO ai_workbench_messages (conversation_id, run_id, role, content, created_at) VALUES (1, 1, 'system', 'x', 0)",
    "INSERT INTO ai_workbench_run_events (run_id, seq, type, payload, created_at) VALUES (1, 1, 'run.failed', '{}', 0)",
    "INSERT INTO ai_workbench_messages (conversation_id, run_id, role, content, interrupted, created_at) VALUES (1, 1, 'user', 'x', 2, 0)",
    "INSERT INTO ai_workbench_runs (conversation_id, input, status, created_at) VALUES (1, '第二条', 'running', 0)",
  ];
  for (const sql of cases) assert.throws(() => db.exec(sql), sql);
}

/** 探针行兼容（verifyAutoincrement 只插无默认值 NOT NULL 列）。 */
function insertProbeRows(db: Db): string {
  const probe = `__b2_probe_${'a'.repeat(12)}__`;
  db.exec(
    "INSERT INTO ai_workbench_agents (name, system_prompt) VALUES ('" +
      probe +
      "', '" +
      probe +
      "')",
  );
  db.exec("INSERT INTO ai_workbench_conversations (title) VALUES ('" + probe + "')");
  db.exec("INSERT INTO ai_workbench_runs (input) VALUES ('" + probe + "')");
  db.exec(
    "INSERT INTO ai_workbench_messages (conversation_id, content) VALUES (1, '" + probe + "')",
  );
  db.exec(
    "INSERT INTO ai_workbench_run_events (run_id, seq, payload) VALUES (1, 1, '" + probe + "')",
  );
  return probe;
}

test('迁移 017：空库全链，5 表存在，agents 恰 6 内置角色且工具策略显式列出首批工具', (t) => {
  const dataDir = tempDataDir(t);
  const first = initDb({ dataDir });
  try {
    assert.deepEqual(first.applied.at(-1), {
      version: MIGRATION_LATEST,
      name: 'ai_workbench_proposals_knowledge',
    });
    assert.equal(first.applied.length, MIGRATION_COUNT);
    const { tables } = {
      tables: (
        first.db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all() as Array<{ name: string }>
      ).map((row) => row.name),
    };
    for (const name of NEW_TABLES) assert.ok(tables.includes(name), `${name} 存在`);
    assert.equal(tables.length, FULL_CHAIN_TABLE_COUNT, '全链表数（批次 3 为 68）');
    assert.equal(tables.length - tablesAt('017'), 2, '017 → 018 差集恰 2 表');
    const agents = builtinAgents(first.db);
    assert.deepEqual([...agents].sort(), [...BUILTIN_NAMES].sort());
    assertBuiltinAgents(first.db);
    for (const name of [
      'ai_workbench_conversations',
      'ai_workbench_runs',
      'ai_workbench_messages',
      'ai_workbench_run_events',
    ]) {
      const n = (first.db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get() as { n: number }).n;
      assert.equal(n, 0, `${name} 0 行`);
    }
    assert.ok(
      (first.db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number }).n >= 0,
    );
    assert.ok(FULL_CHAIN_TABLES.includes('ai_workbench_runs'));
    assert.equal(first.db.prepare('PRAGMA foreign_key_check').all().length, 0, '外键检查空');
    const runsDdl = (
      first.db
        .prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='ai_workbench_runs'")
        .get() as { sql: string }
    ).sql;
    assert.ok(!/trigger_id|trigger_type/.test(runsDdl), 'runs 不建触发器两列（K5）');
    assert.match(runsDdl, /event_cursor/, '事件游标列（更名裁决）');
  } finally {
    first.db.close();
  }
});

test('迁移 017：存量库（016 形态）只应用 017，既有数据零变化；幂等；回滚差集', (t) => {
  const dataDir = tempDataDir(t);
  const seeded = initDb({ dataDir });
  let beforeObjects: string[];
  try {
    beforeObjects = allObjects(seeded.db);
    for (const name of NEW_TABLES) seeded.db.exec(`DROP TABLE ${name}`);
    seeded.db.prepare("DELETE FROM schema_migrations WHERE version = '017'").run();
    seeded.db
      .prepare(
        `INSERT INTO host_plugins (id, name, version, type, manifest_json, source_kind, installed_at, updated_at, last_status)
         VALUES ('zz-mig017', '迁移前插件', '1.0.0', 'utility', '{}', 'upload', 't0', 't0', 'stopped')`,
      )
      .run();
  } finally {
    seeded.db.close();
  }
  const upgraded = initDb({ dataDir });
  try {
    assert.deepEqual(
      upgraded.applied.map((item) => String(item.version)),
      ['017'],
    );
    assert.equal(upgraded.skipped.length, MIGRATION_COUNT - 1);
    assert.equal(
      (upgraded.db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as { n: number }).n,
      1,
      '既有数据零变化',
    );
    assert.equal(builtinAgents(upgraded.db).length, 6);
  } finally {
    upgraded.db.close();
  }
  const second = initDb({ dataDir });
  try {
    assert.equal(second.applied.length, 0);
    assert.equal(second.skipped.length, MIGRATION_COUNT);
    assert.equal(builtinAgents(second.db).length, 6, '幂等不重复预置角色');
  } finally {
    second.db.close();
  }
  // 回滚演练：造回 016 形态（按表 / 索引名字面量 drop + 删 017 记录）→ 差集恰为 017 对象。
  assertRollbackDiff(beforeObjects, dataDir);
  const rebuilt = initDb({ dataDir });
  try {
    assert.deepEqual(
      rebuilt.applied.map((item) => String(item.version)),
      ['017'],
    );
    assert.deepEqual(allObjects(rebuilt.db), beforeObjects, '重放后 sqlite_master 逐行还原');
  } finally {
    rebuilt.db.close();
  }
});

test('迁移 017：CHECK 反例（status / agent_reason / role / event type / 布尔列）与探针行兼容', (t) => {
  const dataDir = tempDataDir(t);
  const { db } = initDb({ dataDir });
  try {
    db.exec(
      "INSERT INTO ai_workbench_conversations (id, title, created_at, updated_at, last_message_at) VALUES (1, '会话', 0, 0, 0)",
    );
    db.exec(
      "INSERT INTO ai_workbench_runs (id, conversation_id, input, created_at) VALUES (1, 1, '查询聚合状态', 0)",
    );
    assertCheckCounterExamples(db);
    const probe = insertProbeRows(db);
    assert.ok(probe.length > 8);
    for (const name of NEW_TABLES) {
      const n = (db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get() as { n: number }).n;
      assert.ok(n >= 1, `${name} 探针行落库`);
    }
  } finally {
    db.close();
  }
});

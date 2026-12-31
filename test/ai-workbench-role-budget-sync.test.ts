/*
 * 预算默认/硬上限与六内置角色默认预算启动期幂等同步（2026-12-31 方案 B）：
 * - BUDGET_DEFAULTS/BUDGET_HARD_LIMITS 与 resolveBudget 边界/超界回落默认（不解释为不限）；
 * - 六角色旧默认 → 新默认（revision + 1、updated_at = now、其余列不变）；
 * - 自定义/额外键/缺键/坏 JSON/数组/空串/builtin=0/已是新默认均零变化；幂等；启动隔离 warn；
 * - 同步使内置角色 revision + 1 后，待审批 update_role_budget 提案按既有 CAS 失败（target_changed）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  BUDGET_DEFAULTS,
  BUDGET_HARD_LIMITS,
} from '../src/modules/ai-workbench/runtime/constants.js';
import { resolveBudget } from '../src/modules/ai-workbench/runtime/agents.js';
import {
  BUILTIN_ROLE_NEW_BUDGET,
  BUILTIN_ROLE_OLD_BUDGETS,
  syncBuiltinRoleBudgets,
} from '../src/modules/ai-workbench/roles/role-budget-sync.js';
import { syncBuiltinRolesAtStartup } from '../src/composition/ai-workbench-runtime.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { createWriteToolPort } from '../src/modules/ai-workbench/tools/write-tools.js';
import { createProposalAdminService } from '../src/modules/ai-workbench/proposals/service.js';
import { createProposalDomains } from '../src/modules/ai-workbench/proposals/domains.js';
import { getProposal } from '../src/modules/ai-workbench/proposals/state.js';
import {
  BUDGET_WRITE_TOOL_DESCRIPTIONS,
  BUDGET_WRITE_TOOL_INPUT_SCHEMAS,
  BUDGET_WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/budget-write-schemas.js';
import { agentIdByName } from './helpers/budget-fixtures.ts';
import type { PlatformDatabase } from '../src/types/db.js';
import type { ProposalExecutorDeps } from '../src/modules/ai-workbench/proposals/executors.js';

type Row = Record<string, unknown>;
const NOW = 1_760_000_000_000;
const ACTOR = { username: 'admin', ip: '127.0.0.1', requestId: 'req-sync' };
const ROLES = ['值班诊断员', '事故复盘员', '配置师', '预算管家', '安全审计员', '通用助手'];

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-sync-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db as unknown as PlatformDatabase;
}

function roleRow(db: PlatformDatabase, name: string): Row {
  return db.prepare('SELECT * FROM ai_workbench_agents WHERE name = ?').get(name) as Row;
}

function setBudget(db: PlatformDatabase, name: string, policy: string): void {
  db.prepare('UPDATE ai_workbench_agents SET budget_policy = ? WHERE name = ?').run(policy, name);
}

function snapshot(db: PlatformDatabase): string {
  return JSON.stringify(db.prepare('SELECT * FROM ai_workbench_agents ORDER BY id').all() as Row[]);
}

function assertNewBudget(policyText: unknown): void {
  const parsed = JSON.parse(String(policyText)) as Row;
  assert.deepEqual(Object.keys(parsed).sort(), [
    'durationSeconds',
    'maxTokens',
    'rounds',
    'toolCalls',
  ]);
  assert.deepEqual(parsed, { ...BUILTIN_ROLE_NEW_BUDGET });
}

test('AC-05：BUDGET_DEFAULTS/BUDGET_HARD_LIMITS 与 resolveBudget 边界/超界回落默认', () => {
  assert.deepEqual(
    { ...BUDGET_DEFAULTS },
    {
      rounds: 20,
      toolCalls: 50,
      durationSeconds: 600,
      maxTokens: 400000,
    },
  );
  assert.deepEqual(
    { ...BUDGET_HARD_LIMITS },
    {
      rounds: 50,
      toolCalls: 200,
      durationSeconds: 1800,
      maxTokens: 1000000,
    },
  );
  for (const raw of ['{}', '', 'not-json', 'null', '[]']) {
    assert.deepEqual(resolveBudget(raw), { ...BUDGET_DEFAULTS }, `回落新默认：${raw}`);
  }
  assert.deepEqual(resolveBudget(JSON.stringify(BUDGET_HARD_LIMITS)), { ...BUDGET_HARD_LIMITS });
  const over = resolveBudget(
    JSON.stringify({ rounds: 51, toolCalls: 201, durationSeconds: 1801, maxTokens: 1000001 }),
  );
  assert.deepEqual(over, { ...BUDGET_DEFAULTS }, '超硬上限按该键回落默认（不解释为不限）');
  assert.deepEqual(
    resolveBudget('{"rounds":0,"toolCalls":1.5,"durationSeconds":-3,"maxTokens":"5"}'),
    {
      ...BUDGET_DEFAULTS,
    },
  );
  assert.deepEqual(resolveBudget('{"rounds":50,"toolCalls":1}'), {
    ...BUDGET_DEFAULTS,
    rounds: 50,
    toolCalls: 1,
  });
});

test('AC-07：六角色旧默认 → 统一新默认，revision+1 与 updated_at=now，其余列不变', (t) => {
  const db = makeDb(t);
  for (const name of ROLES) {
    assert.deepEqual(
      JSON.parse(String(roleRow(db, name).budget_policy)),
      { ...BUILTIN_ROLE_OLD_BUDGETS[name] },
      `${name} 迁移 017 旧默认`,
    );
    db.prepare(
      'UPDATE ai_workbench_agents SET revision = 7, updated_at = 100, enabled = 1 WHERE name = ?',
    ).run(name);
  }
  const before = new Map(ROLES.map((name) => [name, { ...roleRow(db, name) }]));
  const result = syncBuiltinRoleBudgets(db, () => NOW);
  assert.deepEqual(result, { updated: 6, unchanged: 0 });
  for (const name of ROLES) {
    const after = roleRow(db, name);
    const old = before.get(name) as Row;
    assertNewBudget(after.budget_policy);
    assert.equal(after.revision, 8, `${name} revision + 1`);
    assert.equal(after.updated_at, NOW, `${name} updated_at = 注入 now`);
    for (const col of [
      'name',
      'builtin',
      'system_prompt',
      'model_override',
      'tool_policy',
      'enabled',
      'created_at',
    ]) {
      assert.deepEqual(after[col], old[col], `${name} ${col} 不变`);
    }
  }
});

test('AC-07 交叉旧值不误命中：值班诊断员持配置师旧默认时零变化', (t) => {
  const db = makeDb(t);
  setBudget(db, '值班诊断员', JSON.stringify(BUILTIN_ROLE_OLD_BUDGETS.配置师));
  const result = syncBuiltinRoleBudgets(db, () => NOW);
  assert.equal(result.updated, 5);
  assert.equal(result.unchanged, 1);
  const fixed = roleRow(db, '值班诊断员');
  assert.equal(
    fixed.budget_policy,
    JSON.stringify(BUILTIN_ROLE_OLD_BUDGETS.配置师),
    '交叉旧值不改写',
  );
  assertNewBudget(roleRow(db, '事故复盘员').budget_policy);
});

function assertUnchangedCase(
  db: PlatformDatabase,
  name: string,
  policy: string,
  label: string,
): void {
  setBudget(db, name, policy);
  db.prepare('UPDATE ai_workbench_agents SET revision = 5, updated_at = 50 WHERE name = ?').run(
    name,
  );
  const before = { ...roleRow(db, name) };
  const result = syncBuiltinRoleBudgets(db, () => NOW);
  const after = roleRow(db, name);
  assert.equal(result.updated, 0, `${label} 不更新`);
  assert.equal(JSON.stringify(after), JSON.stringify(before), `${label} 逐字节不变`);
}

test('AC-08：自定义值/额外键/缺键/坏 JSON/数组/空串/自定义角色/已是新默认均不覆盖', (t) => {
  const db = makeDb(t);
  // 先把六个内置角色都改成新默认，避免默认旧值干扰逐用例断言。
  syncBuiltinRoleBudgets(db, () => NOW);
  const oldBase = { ...BUILTIN_ROLE_OLD_BUDGETS.值班诊断员 };
  const variants: Array<[string, string]> = [
    [JSON.stringify({ ...oldBase, rounds: 12 }), '改四维之一'],
    [JSON.stringify({ ...oldBase, maxTokens: 300000 }), '改 maxTokens'],
    [JSON.stringify({ ...oldBase, dailyTokens: 500000 }), '额外 dailyTokens'],
    [JSON.stringify({ ...oldBase, monthlyTokens: 1000000 }), '额外 monthlyTokens'],
    [JSON.stringify({ ...oldBase, unknownKey: 1 }), '额外未知键'],
    [JSON.stringify({ ...oldBase, dailyTokens: null }), '额外 null 键'],
    [JSON.stringify({ rounds: 10 }), '缺键'],
    ['', '空串'],
    ['{broken', '非法 JSON'],
    [JSON.stringify([10, 20, 240, 200000]), '数组'],
    [JSON.stringify({ ...oldBase, rounds: '10' }), '字符串数字'],
    ['   ', '纯空白'],
  ];
  for (const [policy, label] of variants) {
    assertUnchangedCase(db, '值班诊断员', policy, label);
  }
  // 键顺序不同/带空白但解析后四键全等 → 命中更新
  setBudget(
    db,
    '值班诊断员',
    ' { "maxTokens": 200000, "durationSeconds": 240, "toolCalls": 20, "rounds": 10 } ',
  );
  assert.equal(syncBuiltinRoleBudgets(db, () => NOW).updated, 1);
  assertNewBudget(roleRow(db, '值班诊断员').budget_policy);
  // 自定义角色（builtin=0）持旧默认 → 不改
  db.prepare("UPDATE ai_workbench_agents SET builtin = 0 WHERE name = '通用助手'").run();
  setBudget(db, '通用助手', JSON.stringify(BUILTIN_ROLE_OLD_BUDGETS.通用助手));
  db.prepare(
    "UPDATE ai_workbench_agents SET revision = 3, updated_at = 30 WHERE name = '通用助手'",
  ).run();
  const customBefore = JSON.stringify(roleRow(db, '通用助手'));
  const result = syncBuiltinRoleBudgets(db, () => NOW);
  assert.equal(result.updated, 0);
  assert.equal(JSON.stringify(roleRow(db, '通用助手')), customBefore);
});

test('AC-09：幂等（二次 updated=0 零变化）、零迁移/表 72 与启动隔离 warn', (t) => {
  const db = makeDb(t);
  assert.deepEqual(
    syncBuiltinRoleBudgets(db, () => NOW),
    { updated: 6, unchanged: 0 },
  );
  const afterFirst = snapshot(db);
  assert.deepEqual(
    syncBuiltinRoleBudgets(db, () => NOW + 10_000),
    {
      updated: 0,
      unchanged: 6,
    },
  );
  assert.equal(snapshot(db), afterFirst, '二次调用零变化（含 revision/updated_at）');
  const migrationFiles = fs.readdirSync(
    path.resolve(import.meta.dirname, '../src/platform/migrations/sql'),
  );
  assert.equal(migrationFiles.filter((name) => /^\d{3}_.*\.sql$/.test(name)).length, 23);
  const tables = db
    .prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
    )
    .get() as { n: number };
  assert.equal(Number(tables.n), 72);

  // 启动隔离：预算同步 SQL 抛错只 warn，不阻断后续步骤。
  const warnings: Array<{ message: string; fields?: Record<string, unknown> }> = [];
  const failingDb = new Proxy(db, {
    get(target, prop) {
      if (prop === 'prepare') {
        return (sql: string) => {
          if (sql.includes('budget_policy')) throw new Error('budget-sync-boom');
          return target.prepare(sql);
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as PlatformDatabase;
  let continued = false;
  assert.doesNotThrow(() => {
    syncBuiltinRolesAtStartup(
      failingDb,
      () => NOW,
      (message, fields) => warnings.push({ message, fields }),
    );
    continued = true;
  });
  assert.equal(continued, true, '启动流程继续');
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].message, '内置角色默认预算同步失败（已隔离）');
  assert.deepEqual(warnings[0].fields, { name: 'Error' });
});

function roleDomainDepsStub(db: PlatformDatabase): Record<string, unknown> {
  return {
    db,
    resourcesNormalizeDeps: null,
    resourcesWrite: { create: () => null, update: () => null, remove: () => null },
    aggregates: {
      setEnabled: () => null,
      aiBudgetUpdate: () => null,
      remove: () => null,
      findInternalById: () => null,
    },
    subscriptions: {
      update: async () => null,
      setEnabled: async () => null,
      remove: async () => null,
      findNameById: () => null,
    },
    monitors: { create: async () => null, update: async () => null, setEnabled: async () => null },
    maintenance: { create: () => null },
    statusEvents: { create: () => null },
    monitorIdsNow: () => new Set<number>(),
    groupsNow: () => new Set<string>(),
    now: () => NOW,
  };
}

function seedBudgetCapability(db: PlatformDatabase): void {
  const op = BUDGET_WRITE_TOOL_OPERATIONS.update_role_budget;
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
      (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
       enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES ('update_role_budget', ?, ?, ?, ?, ?, 'write', 1, 1, '[]', 'tool', ?, 0, ?, ?)`,
  ).run(
    op.operationId,
    op.method,
    op.path,
    BUDGET_WRITE_TOOL_DESCRIPTIONS.update_role_budget,
    JSON.stringify(BUDGET_WRITE_TOOL_INPUT_SCHEMAS.update_role_budget),
    'e'.repeat(64),
    NOW,
    NOW,
  );
}

function seedRun(db: PlatformDatabase): number {
  const conv = db
    .prepare(
      "INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES ('同步冲突', ?, ?)",
    )
    .run(NOW, NOW) as { lastInsertRowid: number | bigint };
  const run = db
    .prepare(
      `INSERT INTO ai_workbench_runs
         (conversation_id, source, agent_id, agent_reason, status, input, title, model, started_by, started_at, created_at)
       VALUES (?, 'conversation', NULL, 'auto', 'running', '调预算', '运行', 'm', 'admin', ?, ?)`,
    )
    .run(Number(conv.lastInsertRowid), NOW, NOW) as { lastInsertRowid: number | bigint };
  return Number(run.lastInsertRowid);
}

function buildRoleProposalStack(db: PlatformDatabase): {
  dispatcher: ReturnType<typeof createToolDispatcher>;
  admin: ReturnType<typeof createProposalAdminService>;
  audit: Row[];
} {
  const audit: Row[] = [];
  const executor: ProposalExecutorDeps = {
    db,
    audit: {
      write: (entry: Row) => {
        audit.push(entry);
        return true;
      },
    },
    warn: () => {},
    now: () => NOW,
    domains: createProposalDomains(roleDomainDepsStub(db) as never),
    reloadCapability: (toolName: string) =>
      db
        .prepare(
          'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
        )
        .get(toolName) as
        { enabled: number; stale: number; schema_hash: string; input_schema: string } | undefined,
  };
  return {
    dispatcher: createToolDispatcher({
      db,
      clock: () => NOW,
      writeTools: createWriteToolPort(executor),
    }),
    admin: createProposalAdminService({
      db,
      audit: executor.audit,
      now: () => NOW,
      warn: () => {},
      executor,
    }),
    audit,
  };
}

test('AC-10：同步使内置角色 revision+1 后，待审批 update_role_budget 走既有 CAS 失败（target_changed）', async (t) => {
  const db = makeDb(t);
  seedBudgetCapability(db);
  const agentId = agentIdByName(db, '通用助手');
  db.prepare('UPDATE ai_workbench_agents SET revision = 1, updated_at = 0 WHERE id = ?').run(
    agentId,
  );
  const { dispatcher, admin, audit } = buildRoleProposalStack(db);
  const runId = seedRun(db);
  const created = (await dispatcher({
    toolName: 'update_role_budget',
    args: { agentId, body: { dailyTokens: 123 } },
    allowedTools: ['update_role_budget'],
    signal: new AbortController().signal,
    context: { runId, actor: 'admin' },
  })) as Row;
  const proposal = created.proposal as Row;
  const before = getProposal(db, Number(proposal.id)) as unknown as Row;
  assert.equal(before.target_revision, 1);
  assert.equal(syncBuiltinRoleBudgets(db, () => NOW).updated, 6);
  assert.equal(roleRow(db, '通用助手').revision, 2);
  const budgetAfterSync = String(roleRow(db, '通用助手').budget_policy);
  assert.equal(budgetAfterSync, JSON.stringify(BUILTIN_ROLE_NEW_BUDGET), '同步后为新默认');
  const result = (await admin.approve(
    Number(proposal.id),
    { proposalRevision: Number(before.proposal_revision), confirm: true },
    ACTOR,
  )) as { data: Row };
  assert.equal(result.data.status, 'failed');
  assert.equal(result.data.failureKind, 'target_changed');
  assert.equal(roleRow(db, '通用助手').budget_policy, budgetAfterSync, '冲突后预算零变化');
  assert.equal(
    audit.filter((entry) => entry.action === 'ai.agent.budget_update').length,
    0,
    '冲突不写域审计',
  );
});

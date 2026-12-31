/*
 * 角色管理与 update_role_budget 预算提案一致性（AC-11，Phase 4 批 5）：
 * - 共用预算范围常量 / null 清除 / 未知键保留与 revision CAS；两路径互相触发冲突；
 * - 启动期角色同步使 revision + 1 后，待审批预算提案执行得 target_revision_conflict。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createRoleService } from '../src/modules/ai-workbench/roles/role-service.js';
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
import {
  FORENSICS_BUILTIN_ROLE_SEEDS,
  SEARCH_KNOWLEDGE_TOOL,
  syncForensicsBuiltinRoles,
} from '../src/modules/ai-workbench/forensics/role-sync.js';
import { BUDGET_READ_TOOL_NAMES } from '../src/modules/ai-workbench/budget/tool-names.js';
import type { PlatformDatabase } from '../src/types/db.js';
import type { ProposalExecutorDeps } from '../src/modules/ai-workbench/proposals/executors.js';

type Row = Record<string, unknown>;
const NOW = 1_760_000_000_000;
const ACTOR = { username: 'admin', ip: '127.0.0.1', requestId: 'req-ac11' };

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b5-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function domainDepsStub(db: PlatformDatabase): Record<string, unknown> {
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

function insertBudgetCapability(db: PlatformDatabase): void {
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

function createBudgetFixtureRole(db: PlatformDatabase, audit: Row[]) {
  const roleService = createRoleService({
    db,
    audit: { write: (entry: Row) => audit.push(entry) },
    now: () => NOW,
  });
  const created = roleService.createRole(
    {
      name: 'aiwb-p4b5-预算角色',
      systemPrompt: '预算角色',
      budgetPolicy: { rounds: 5, dailyTokens: 100, monthlyTokens: 200 },
    },
    ACTOR,
  );
  assert.equal(created.ok, true);
  const role = created.ok ? created.role : undefined;
  assert.ok(role);
  return { roleService, role };
}

function createBudgetProposalServices(db: PlatformDatabase, audit: Row[]) {
  const executor: ProposalExecutorDeps = {
    db,
    audit: { write: (entry: Row) => audit.push(entry) },
    warn: () => {},
    now: () => NOW,
    domains: createProposalDomains(domainDepsStub(db) as never),
    reloadCapability: (toolName: string) =>
      db
        .prepare(
          'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
        )
        .get(toolName) as
        { enabled: number; stale: number; schema_hash: string; input_schema: string } | undefined,
  };
  const dispatcher = createToolDispatcher({
    db,
    clock: () => NOW,
    writeTools: createWriteToolPort(executor),
  });
  const admin = createProposalAdminService({
    db,
    audit: executor.audit,
    now: () => NOW,
    warn: () => {},
    executor,
  });
  return { dispatcher, admin };
}

function insertBudgetRun(db: PlatformDatabase): { conversationId: number; runId: number } {
  const conversation = db
    .prepare(
      "INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES ('预算提案', ?, ?)",
    )
    .run(NOW, NOW) as { lastInsertRowid: number | bigint };
  const conversationId = Number(conversation.lastInsertRowid);
  const run = db
    .prepare(
      `INSERT INTO ai_workbench_runs
         (conversation_id, source, agent_id, agent_reason, status, input, title, model, started_by, started_at, created_at)
       VALUES (?, 'conversation', NULL, 'auto', 'running', '调预算', '运行', 'm', 'admin', ?, ?)`,
    )
    .run(conversationId, NOW, NOW) as { lastInsertRowid: number | bigint };
  return { conversationId, runId: Number(run.lastInsertRowid) };
}

function buildFixture(t: { after(fn: () => unknown): unknown }) {
  const db = makeDb(t);
  syncForensicsBuiltinRoles(db, () => NOW - 1);
  insertBudgetCapability(db);
  const audit: Row[] = [];
  const { roleService, role } = createBudgetFixtureRole(db, audit);
  const { dispatcher, admin } = createBudgetProposalServices(db, audit);
  const { conversationId, runId } = insertBudgetRun(db);
  const dispatch = async (args: Row) =>
    (await dispatcher({
      toolName: 'update_role_budget',
      args,
      allowedTools: ['update_role_budget'],
      signal: new AbortController().signal,
      context: { runId, actor: 'admin', conversationId },
    })) as Row;
  const approve = async (proposalId: number) => {
    const row = getProposal(db, proposalId) as unknown as Row;
    const result = (await admin.approve(
      proposalId,
      { proposalRevision: Number(row.proposal_revision), confirm: true },
      { username: 'admin' },
    )) as { data: Row };
    return result.data;
  };
  return { db, roleService, role, audit, dispatch, approve };
}

type BudgetFixture = ReturnType<typeof buildFixture>;

function roleState(db: PlatformDatabase, id: number): Row {
  return db
    .prepare('SELECT budget_policy, revision FROM ai_workbench_agents WHERE id = ?')
    .get(id) as Row;
}

async function assertProposalConflictAfterPatch(f: BudgetFixture, roleId: number): Promise<void> {
  // ① 待审批提案 P（targetRevision=1）→ 管理面 PATCH → 批准 P 得 target_changed，数据零变化。
  const p1 = await f.dispatch({ agentId: roleId, body: { dailyTokens: 1000 } });
  const p1Row = getProposal(f.db, Number((p1.proposal as Row).id)) as unknown as Row;
  assert.equal(p1Row.target_revision, 1);
  const patched = f.roleService.updateRole(
    roleId,
    { expectedRevision: 1, budgetPolicy: { dailyTokens: 500 } },
    ACTOR,
  );
  assert.equal(patched.ok, true);
  assert.equal(roleState(f.db, roleId).revision, 2);
  const auditBeforeApprove = f.audit.filter(
    (entry) => entry.action === 'ai.agent.budget_update',
  ).length;
  const approved1 = await f.approve(Number((p1.proposal as Row).id));
  assert.equal(approved1.status, 'failed');
  assert.equal(approved1.failureKind, 'target_changed');
  assert.equal(
    f.audit.filter((entry) => entry.action === 'ai.agent.budget_update').length,
    auditBeforeApprove,
    '冲突不写域审计',
  );
  const afterConflict = JSON.parse(String(roleState(f.db, roleId).budget_policy)) as Row;
  assert.equal(afterConflict.dailyTokens, 500, '提案冲突后预算保持管理面改动');
  assert.equal(afterConflict.rounds, 5);
  assert.equal(afterConflict.monthlyTokens, 200);
}

async function assertStalePatchAfterApprovedProposal(
  f: BudgetFixture,
  roleId: number,
): Promise<void> {
  // ② 新提案 P2（基于新 revision 2）批准后，旧 expectedRevision PATCH 得 409。
  const p2 = await f.dispatch({ agentId: roleId, body: { dailyTokens: 300 } });
  const p2Row = getProposal(f.db, Number((p2.proposal as Row).id)) as unknown as Row;
  assert.equal(p2Row.target_revision, 2);
  const approved2 = await f.approve(Number((p2.proposal as Row).id));
  assert.equal(approved2.status, 'completed');
  assert.equal(roleState(f.db, roleId).revision, 3);
  const stalePatch = f.roleService.updateRole(
    roleId,
    { expectedRevision: 2, budgetPolicy: { dailyTokens: 400 } },
    ACTOR,
  );
  assert.equal(stalePatch.ok, false);
  if (!stalePatch.ok) {
    assert.equal(stalePatch.status, 409);
    assert.equal(stalePatch.code, 'revision_conflict');
    assert.equal(stalePatch.message, '角色在此期间被修改，请刷新后重试');
  }
  assert.equal(JSON.parse(String(roleState(f.db, roleId).budget_policy)).dailyTokens, 300);
}

async function assertRangeAndClear(f: BudgetFixture, roleId: number): Promise<void> {
  // ③ 两路径同一范围（越界拒绝）；null / clear 均清除并保留其他键。
  const outOfRangePatch = f.roleService.updateRole(
    roleId,
    { expectedRevision: 3, budgetPolicy: { dailyTokens: 1_000_000_001 } },
    ACTOR,
  );
  assert.equal(outOfRangePatch.ok, false);
  if (!outOfRangePatch.ok) {
    assert.equal(outOfRangePatch.status, 422);
    assert.equal(outOfRangePatch.fieldErrors?.[0]?.message, '预算参数超出允许范围');
  }
  await assert.rejects(
    () => f.dispatch({ agentId: roleId, body: { dailyTokens: 1_000_000_001 } }),
    (err: { code?: string; extra?: { code?: string } }) =>
      (err.code ?? err.extra?.code) === 'invalid_args',
  );
  const clearedPatch = f.roleService.updateRole(
    roleId,
    { expectedRevision: 3, budgetPolicy: { dailyTokens: null } },
    ACTOR,
  );
  assert.equal(clearedPatch.ok, true);
  const afterNull = JSON.parse(String(roleState(f.db, roleId).budget_policy)) as Row;
  assert.equal(Object.hasOwn(afterNull, 'dailyTokens'), false);
  assert.equal(afterNull.monthlyTokens, 200);
  assert.equal(afterNull.rounds, 5);
  const clearProposal = await f.dispatch({ agentId: roleId, body: { clearMonthly: true } });
  assert.equal((await f.approve(Number((clearProposal.proposal as Row).id))).status, 'completed');
  const afterClear = JSON.parse(String(roleState(f.db, roleId).budget_policy)) as Row;
  assert.equal(Object.hasOwn(afterClear, 'monthlyTokens'), false);
  assert.equal(afterClear.rounds, 5);
}

async function assertSyncRevisionConflict(f: BudgetFixture): Promise<void> {
  // ④ 启动期同步（预算管家 5 → 6）使 revision + 1 后，待审批提案执行冲突、预算零变化。
  const budgetSeed = FORENSICS_BUILTIN_ROLE_SEEDS.find((seed) => seed.name === '预算管家');
  assert.ok(budgetSeed);
  const middle = [...budgetSeed.oldTools, ...BUDGET_READ_TOOL_NAMES];
  const budgetRole = f.db
    .prepare("SELECT id FROM ai_workbench_agents WHERE name = '预算管家'")
    .get() as { id: number };
  f.db
    .prepare('UPDATE ai_workbench_agents SET tool_policy = ?, revision = 10 WHERE id = ?')
    .run(JSON.stringify(middle), budgetRole.id);
  const p3 = await f.dispatch({ agentId: budgetRole.id, body: { dailyTokens: 123 } });
  const p3Row = getProposal(f.db, Number((p3.proposal as Row).id)) as unknown as Row;
  assert.equal(p3Row.target_revision, 10);
  assert.equal(syncForensicsBuiltinRoles(f.db, () => NOW + 1).updated, 1);
  const synced = roleState(f.db, budgetRole.id);
  assert.equal(Number(synced.revision), 11);
  const finalTools = JSON.parse(
    String(
      (
        f.db
          .prepare('SELECT tool_policy FROM ai_workbench_agents WHERE id = ?')
          .get(budgetRole.id) as {
          tool_policy: string;
        }
      ).tool_policy,
    ),
  ) as string[];
  assert.equal(finalTools.length, middle.length + 1);
  assert.ok(finalTools.includes(SEARCH_KNOWLEDGE_TOOL));
  const beforeBudget = String(synced.budget_policy);
  const approved3 = await f.approve(Number((p3.proposal as Row).id));
  assert.equal(approved3.status, 'failed');
  assert.equal(approved3.failureKind, 'target_changed');
  assert.equal(roleState(f.db, budgetRole.id).budget_policy, beforeBudget, '预算数据零变化');
}

test('AC-11：管理面 PATCH 与提案互相触发冲突；null 清除与范围一致；同步 revision +1 后提案冲突', async (t) => {
  const f = buildFixture(t);
  const roleId = Number(f.role.id);
  await assertProposalConflictAfterPatch(f, roleId);
  await assertStalePatchAfterApprovedProposal(f, roleId);
  await assertRangeAndClear(f, roleId);
  await assertSyncRevisionConflict(f);
});

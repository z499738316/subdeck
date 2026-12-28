/*
 * 触发器提案端到端（Phase 2 批次 1，AC-05/06/07/08/09/10/11）：
 * 真实链路（批 3 同款）：能力行（四件 enabled=1 + role_visibility 指定角色）→ planStart
 * （selectAgentCapabilities + visibleToolNames）→ 受控上游返回 tool_call → run-loop 调
 * 真实 dispatcher 写路径 → WriteToolPort → 提案落库 → approveProposal（真实执行链：
 * 能力复核 → dryRun 复核 → 目标比对 → 快照 → 业务方法 → 域审计 → 回写）。
 * 断言审计序列（读注入的审计 spy）与库内逐表比对；临时 DATA_DIR 用后清理。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  createAiWorkbenchService,
  type RequestActor,
} from '../src/modules/ai-workbench/service.js';
import { syncCapabilityRegistry } from '../src/modules/ai-workbench/registry.js';
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/schemas.js';
import {
  TRIGGER_WRITE_TOOL_INPUT_SCHEMAS,
  TRIGGER_WRITE_TOOL_NAMES,
  TRIGGER_WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/trigger-write-schemas.js';
import { WRITE_TOOL_OPERATIONS } from '../src/modules/ai-workbench/tools/write-schemas.js';
import {
  getProposal,
  insertProposal,
  proposalNumber,
} from '../src/modules/ai-workbench/proposals/state.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { sanitizeValue } from '../src/shared/version-redaction.js';
import { stableStringify } from '../src/modules/ai-workbench/proposals/audit.js';
import { createProposalDomains } from '../src/modules/ai-workbench/proposals/domains.js';
import { viewOf } from '../src/modules/ai-workbench/proposals/proposal-view.js';
import {
  createProposalDraft,
  ProposalValidationError,
} from '../src/modules/ai-workbench/proposals/proposal-create.js';
import { SANITIZATION_FIDELITY_MESSAGE } from '../src/modules/ai-workbench/triggers/validate.js';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';
import { TRIGGER_AUDIT_ACTIONS } from '../src/modules/ai-workbench/triggers/audit.js';
import type { PlatformDatabase } from '../src/types/db.js';

const ROLE = '通用助手';
const ACTOR: RequestActor = { username: 'admin', ip: '127.0.0.1', requestId: 'req-aitrig' };
const PREFIX = 'aitrig-p2b1-';
const SCHEMA_HASH = 'a'.repeat(64);

interface Fixture {
  db: PlatformDatabase;
  audit: Array<Record<string, unknown>>;
  service: ReturnType<typeof createAiWorkbenchService>;
  conversationId: number;
  /** 生成路径唯一入口的执行器依赖（组件级断言用，与真实链路同一 createProposalDraft）。 */
  stackExecutor: import('../src/modules/ai-workbench/proposals/executors.js').ProposalExecutorDeps;
  setScript(
    script: Array<{ content: string; toolCalls?: Array<{ name: string; args: unknown }> }>,
  ): void;
}

function fakeResponse(payload: unknown) {
  return {
    status: 200,
    ok: true,
    text: async () => JSON.stringify(payload),
    clone: () => ({ body: null }),
  };
}

function seedCapabilities(db: PlatformDatabase): void {
  syncCapabilityRegistry(
    db,
    [
      ...Object.entries(TOOL_OPERATIONS).map(([tool, op]) => ({
        toolName: tool,
        operationId: op.operationId,
        method: op.method,
        path: op.path,
        description: TOOL_DESCRIPTIONS[tool as keyof typeof TOOL_DESCRIPTIONS],
        inputSchemaJson: JSON.stringify(
          TOOL_INPUT_SCHEMAS[tool as keyof typeof TOOL_INPUT_SCHEMAS],
        ),
        risk: 'read' as const,
        elevated: false,
        schemaHash: SCHEMA_HASH,
        source: 'route',
      })),
      ...Object.entries(WRITE_TOOL_OPERATIONS)
        .filter(([, op]) => op.source === 'route')
        .map(([tool, op]) => ({
          toolName: tool,
          operationId: op.operationId,
          method: op.method,
          path: op.path,
          description: '存量路由写能力描述（占位，不少于二十个字符的长度要求）',
          inputSchemaJson: JSON.stringify({
            type: 'object',
            additionalProperties: false,
            properties: {},
          }),
          risk: op.risk,
          elevated: op.elevated,
          schemaHash: SCHEMA_HASH,
          source: 'route',
        })),
      ...TRIGGER_WRITE_TOOL_NAMES.map((tool) => {
        const identity = TRIGGER_WRITE_TOOL_OPERATIONS[tool];
        return {
          toolName: tool,
          operationId: identity.operationId,
          method: identity.method,
          path: identity.path,
          description: '触发器写提案能力描述（不少于二十个字符的长度要求）',
          inputSchemaJson: JSON.stringify(TRIGGER_WRITE_TOOL_INPUT_SCHEMAS[tool]),
          risk: identity.risk,
          elevated: identity.elevated,
          schemaHash: SCHEMA_HASH,
          source: identity.source,
        };
      }),
    ],
    1_700_000_000_000,
  );
  // 模拟管理员在能力面板显式启用并指定角色（四件可见可达）。
  db.prepare(
    "UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = ? WHERE source = 'tool'",
  ).run(JSON.stringify([ROLE]));
}

interface FixtureState {
  audit: Array<Record<string, unknown>>;
  holder: {
    script: Array<{ content: string; toolCalls?: Array<{ name: string; args: unknown }> }>;
  };
}

function makeTempDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aitrig-p-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  seedCapabilities(db);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function makeScriptFetch(state: FixtureState) {
  return (_input: unknown, init?: unknown) => {
    const init_ = init as { body?: unknown } | undefined;
    void JSON.parse(String(init_?.body ?? '{}'));
    const next = state.holder.script.shift() ?? { content: '完成' };
    const tool_calls = (next.toolCalls ?? []).map((call, index) => ({
      id: `tc-${index}`,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.args) },
    }));
    return Promise.resolve(
      fakeResponse({
        choices: [
          { message: { content: next.content, ...(tool_calls.length > 0 ? { tool_calls } : {}) } },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
    );
  };
}

function makeTriggerDomainDeps(db: PlatformDatabase): Record<string, unknown> {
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
    monitorIdsNow: () => new Set(),
    groupsNow: () => new Set(),
  };
}

/** 组件级断言用的执行器依赖：与真实链路同一 createProposalDraft 入口（domains 直接构造）。 */
function makeStackExecutor(
  db: PlatformDatabase,
  auditSink: Array<Record<string, unknown>>,
): Fixture['stackExecutor'] {
  return {
    db,
    audit: { write: (entry) => void auditSink.push(entry as Record<string, unknown>) },
    warn: () => {},
    now: Date.now,
    domains: createProposalDomains(makeTriggerDomainDeps(db) as never),
    reloadCapability: (toolName: string) =>
      db
        .prepare(
          'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
        )
        .get(toolName) as {
        enabled: number;
        stale: number;
        schema_hash: string;
        input_schema: string;
      },
  };
}

function makeFixture(t: { after(fn: () => unknown): unknown }): Fixture {
  const db = makeTempDb(t);
  const state: FixtureState = { audit: [], holder: { script: [] } };
  // M-7 终审返工：启用闸门校验渠道存在且启用——夹具预置投递引用的渠道 1/2。
  db.prepare(
    "INSERT INTO notification_channels (name, type, enabled, events, config_encrypted, created_at, updated_at) VALUES ('wh1', 'webhook', 1, '[]', 'x', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO notification_channels (name, type, enabled, events, config_encrypted, created_at, updated_at) VALUES ('wh2', 'webhook', 1, '[]', 'x', 0, 0)",
  ).run();
  // 真实 dispatcher（写路径 → WriteToolPort → 提案）：与装配根同构，写提案走服务的
  // createWriteProposal（惰性解循环引用，ai-workbench-runtime.ts 同款）。
  const serviceHolder: { value?: ReturnType<typeof createAiWorkbenchService> } = {};
  const dispatcher = createToolDispatcher({
    db,
    writeTools: {
      createProposal: (input) => {
        const current = serviceHolder.value;
        if (!current) throw new Error('服务未就绪');
        return Promise.resolve(current.createWriteProposal(input));
      },
    },
  });
  const service = createAiWorkbenchService({
    db,
    audit: { write: (entry) => void state.audit.push(entry as Record<string, unknown>) },
    readAiConfig: () => ({
      baseUrl: 'https://upstream.invalid/v1',
      model: 'unit-model',
      apiKey: 'unit-key',
    }),
    fetchImpl: makeScriptFetch(state) as never,
    callTool: dispatcher,
    proposalDomains: makeTriggerDomainDeps(db) as never,
  });
  const conversation = service.createConversation({ title: `${PREFIX}会话` });
  serviceHolder.value = service;
  // 组件级断言用的执行器依赖：与真实链路同一 createProposalDraft 入口（domains 直接构造）。
  const stackExecutor = makeStackExecutor(db, state.audit);
  return {
    db,
    audit: state.audit,
    service,
    conversationId: conversation.id,
    stackExecutor,
    setScript: (script) => {
      state.holder.script = script;
    },
  };
}

function auditActionsOf(fixture: Fixture): string[] {
  return fixture.audit.map((entry) => String(entry.action));
}

/** 让角色指定当前会话（运行按会话归属匹配角色策略）。 */
async function runTool(
  fixture: Fixture,
  tool: string,
  args: Record<string, unknown>,
): Promise<void> {
  fixture.setScript([
    { content: '', toolCalls: [{ name: tool, args }] },
    { content: '已生成提案' },
  ]);
  await fixture.service.sendMessage(
    fixture.conversationId,
    { content: `${PREFIX}口述`, agent: ROLE },
    ACTOR,
  );
  // 等待运行结束（受控上游两轮）。
  for (let index = 0; index < 50; index += 1) {
    const runs = fixture.db
      .prepare('SELECT status FROM ai_workbench_runs WHERE conversation_id = ?')
      .all(fixture.conversationId) as Array<{ status: string }>;
    if (runs.every((run) => run.status !== 'running')) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('运行未在预期时间内结束');
}

/** 口述创建并批准（返回触发器行）——供修改 / 删除 / 启停 / M12 用例作为前置。 */
async function createViaProposal(
  fixture: Fixture,
  args: Record<string, unknown>,
): Promise<{ triggerId: number; row: Record<string, unknown> }> {
  await runTool(fixture, 'create_trigger', args);
  const pending = latestPendingProposal(fixture.db);
  const approve = (await fixture.service.approveProposal(
    pending.id,
    { proposalRevision: pending.row.proposal_revision, confirm: true },
    ACTOR,
  )) as { data: { status: string } };
  assert.equal(approve.data.status, 'completed', '前置创建应执行完成');
  const created = fixture.db
    .prepare('SELECT * FROM ai_workbench_triggers WHERE name = ?')
    .get((args.body as Record<string, unknown>).name as string) as
    Record<string, unknown> | undefined;
  assert.ok(created, '前置创建应落库');
  return { triggerId: Number(created.id), row: created };
}

function latestPendingProposal(db: PlatformDatabase): {
  id: number;
  row: NonNullable<ReturnType<typeof getProposal>>;
} {
  const row = db
    .prepare(
      "SELECT id FROM ai_workbench_proposals WHERE target_type = 'trigger' AND status IN ('pending','awaiting_approval') ORDER BY id DESC LIMIT 1",
    )
    .get() as { id: number } | undefined;
  assert.ok(row, '应有待处理触发器提案');
  const fresh = getProposal(db, row.id);
  assert.ok(fresh);
  return { id: row.id, row: fresh };
}

const CRON_BODY = () => ({
  body: {
    name: `${PREFIX}每日巡检`,
    type: 'cron',
    schedule: '30 8 * * *',
    promptTemplate: '生成巡检摘要发给值班角色',
    delivery: { channelIds: [1, 2], deepLink: false },
    dedupe: { cooldownSeconds: 300 },
  },
});

async function assertProposalCreated(
  fixture: Fixture,
  beforeTriggers: number,
): Promise<{ id: number; row: NonNullable<ReturnType<typeof getProposal>> }> {
  await runTool(fixture, 'create_trigger', CRON_BODY());
  const pending = latestPendingProposal(fixture.db);
  const { id, row } = pending;
  assert.equal(row.kind, 'create');
  assert.equal(row.target_type, 'trigger');
  assert.equal(row.risk, 'write');
  // M-6 终审返工：create/update/toggle elevated=true（00 裁决「四工具标高危」；delete 不受 elevated 修饰）。
  assert.equal(row.elevated, 1);
  // M-6 后 elevated 提案初始态 = awaiting_approval（既有规则：elevated → 显式确认态）。
  assert.equal(row.status, 'awaiting_approval');
  assert.match(row.number_text, /^PB-\d{6}$/);
  assert.ok(row.title.length > 0, '标题为运行时固定句式');
  assert.ok(row.target_id === null, '新建提案 target_id 为 NULL（不序列化成 0）');
  const payload = JSON.parse(row.payload) as Record<string, unknown>;
  assert.deepEqual(Object.keys(payload).sort(), ['body'], 'payload 顶层键 = body');
  assert.ok(row.summary.length > 0);
  assert.ok(row.origin.length > 0, '带溯源 origin');
  assert.equal(
    (fixture.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_triggers').get() as { n: number })
      .n,
    beforeTriggers,
    '批准前触发器表 0 行变化',
  );
  assert.deepEqual(
    auditActionsOf(fixture).filter((action) => action.startsWith('ai.trigger.')),
    [],
    '批准前无触发器审计',
  );
  return { id, row };
}

function assertCreatedRow(fixture: Fixture): void {
  const rows = fixture.db.prepare('SELECT * FROM ai_workbench_triggers').all() as Array<
    Record<string, unknown>
  >;
  assert.equal(rows.length, 1, '触发器表恰 1 行');
  const created = rows[0];
  assert.equal(created.name, CRON_BODY().body.name);
  assert.equal(created.type, 'cron');
  assert.equal(created.schedule, CRON_BODY().body.schedule);
  assert.equal(created.enabled, 1, '默认启用');
  assert.equal(created.created_by, 'proposal');
  assert.equal(created.last_fired_at, null, 'last_fired_at 空');
  assert.equal(created.webhook_token, null, 'webhook_token 空');
  assert.deepEqual(JSON.parse(String(created.delivery)), CRON_BODY().body.delivery);
  assert.deepEqual(JSON.parse(String(created.dedupe)), CRON_BODY().body.dedupe);
}

/** P5 审计序 + 域审计 detail 白名单。 */
function assertAuditSequence(fixture: Fixture): void {
  assert.deepEqual(
    auditActionsOf(fixture),
    [
      'ai.run.started',
      'ai.proposal.created',
      'ai.run.completed',
      'ai.proposal.approved',
      TRIGGER_AUDIT_ACTIONS.created,
      'ai.proposal.executed',
    ],
    '审计恰序恰条（提案四段 + 运行两段）',
  );
  const triggerAudit = fixture.audit.find(
    (entry) => entry.action === TRIGGER_AUDIT_ACTIONS.created,
  ) as {
    detail: Record<string, unknown>;
  };
  assert.deepEqual(
    Object.keys(triggerAudit.detail).sort(),
    ['name', 'triggerId', 'type', 'via', 'proposal'].sort(),
    'detail 只记标量白名单（+via/proposal）',
  );
  assert.ok(!JSON.stringify(triggerAudit.detail).includes('巡检摘要'), 'detail 不含模板正文');
}

async function assertDuplicateApprovalRejected(
  fixture: Fixture,
  id: number,
  revision: number,
): Promise<void> {
  try {
    await fixture.service.approveProposal(id, { proposalRevision: revision, confirm: true }, ACTOR);
    assert.fail('重复批准应 409');
  } catch (error) {
    assert.equal(
      (error as { status?: number }).status,
      409,
      '重复批准第二次 409（HttpError.status）',
    );
    assert.equal(
      (error as { extra?: { code?: string } }).extra?.code,
      'proposal_revision_conflict',
    );
  }
}

test('P1–P7 口述创建：提案形态、批准前零副作用、执行链序、落库值、审计序、重复批准、预演零副作用', async (t) => {
  const fixture = makeFixture(t);
  const beforeTables = fixture.db
    .prepare('SELECT (SELECT COUNT(*) FROM ai_workbench_triggers) AS triggers')
    .get() as { triggers: number };
  const { id, row } = await assertProposalCreated(fixture, beforeTables.triggers);
  const approve = (await fixture.service.approveProposal(
    id,
    { proposalRevision: row.proposal_revision, confirm: true },
    ACTOR,
  )) as {
    data: { status: string };
  };
  assert.equal(approve.data.status, 'completed');
  assertCreatedRow(fixture);
  assertAuditSequence(fixture);
  await assertDuplicateApprovalRejected(fixture, id, row.proposal_revision);
  // P7 预演零副作用已由批准前逐表零变化覆盖；exec_result 不含敏感值。
  const finalRow = getProposal(fixture.db, id);
  assert.ok(finalRow);
  assert.ok(!String(finalRow.exec_result ?? '').includes('unit-key'));
});

test('P8 事件类型创建同样走通（event_key 必填）', async (t) => {
  const fixture = makeFixture(t);
  await runTool(fixture, 'create_trigger', {
    body: {
      name: `${PREFIX}体检失败事件`,
      type: 'event',
      eventKey: 'service_down',
      promptTemplate: '体检失败时生成诊断摘要',
    },
  });
  const { id, row } = latestPendingProposal(fixture.db);
  assert.equal(row.kind, 'create');
  const result = (await fixture.service.approveProposal(
    id,
    { proposalRevision: row.proposal_revision, confirm: true },
    ACTOR,
  )) as {
    data: { status: string };
  };
  assert.equal(result.data.status, 'completed');
  const created = fixture.db
    .prepare("SELECT * FROM ai_workbench_triggers WHERE type = 'event'")
    .get() as Record<string, unknown>;
  assert.equal(created.event_key, 'service_down');
  assert.equal(created.schedule, null);
});

test('P9–P12 webhook 拒绝、未知键拒绝、拒绝路径零落库零审计、批末终检', async (t) => {
  const fixture = makeFixture(t);
  await runTool(fixture, 'create_trigger', {
    body: { name: `${PREFIX}webhook尝试`, type: 'webhook', promptTemplate: '模板' },
  });
  // 生成时被拒 → 不落提案（失败信封计入工具结果，不创建提案行）。
  const proposals = fixture.db
    .prepare("SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE target_type = 'trigger'")
    .get() as { n: number };
  assert.equal(proposals.n, 0, 'webhook 创建不落提案');
  assert.ok(
    !auditActionsOf(fixture).some((action) => action.startsWith('ai.trigger.')),
    '拒绝路径不写触发器审计',
  );
  // 未知键拒绝（schema 封闭，webhook_token 也在内）。
  await runTool(fixture, 'create_trigger', {
    body: {
      name: `${PREFIX}未知键`,
      type: 'cron',
      schedule: '0 9 * * *',
      promptTemplate: '模板',
      webhookToken: 'x',
    },
  });
  assert.equal(
    (
      fixture.db
        .prepare("SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE target_type = 'trigger'")
        .get() as { n: number }
    ).n,
    0,
    '未知键不落提案',
  );
  // 批末终检（AC-07-5）。
  assert.equal(
    (
      fixture.db
        .prepare(
          "SELECT COUNT(*) AS n FROM ai_workbench_triggers WHERE type = 'webhook' OR webhook_token IS NOT NULL",
        )
        .get() as { n: number }
    ).n,
    0,
  );
});

async function assertUpdateApproved(fixture: Fixture, triggerId: number): Promise<void> {
  await runTool(fixture, 'update_trigger', {
    id: triggerId,
    body: { schedule: '0 9 * * *', promptTemplate: '修改后的巡检模板' },
  });
  const { id, row } = latestPendingProposal(fixture.db);
  assert.equal(row.kind, 'update');
  assert.equal(row.risk, 'write');
  assert.equal(row.status, 'awaiting_approval');
  assert.ok(row.target_fingerprint, '记录目标指纹');
  const diff = JSON.parse(String(row.diff_json)) as {
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(diff.before).sort(), ['promptTemplate', 'schedule']);
  assert.deepEqual(Object.keys(diff.after).sort(), ['promptTemplate', 'schedule']);
  const result = (await fixture.service.approveProposal(
    id,
    { proposalRevision: row.proposal_revision, confirm: true },
    ACTOR,
  )) as {
    data: { status: string };
  };
  assert.equal(result.data.status, 'completed');
  const updated = fixture.db
    .prepare('SELECT * FROM ai_workbench_triggers WHERE id = ?')
    .get(triggerId) as Record<string, unknown>;
  assert.equal(updated.schedule, '0 9 * * *');
  assert.equal(updated.prompt_template, '修改后的巡检模板');
  assert.equal(updated.enabled, 1, '启用状态不变');
  assert.equal(updated.created_by, 'proposal', 'created_by 不变');
  const updatedAudits = fixture.audit.filter(
    (entry) => entry.action === TRIGGER_AUDIT_ACTIONS.updated,
  );
  assert.equal(updatedAudits.length, 1, 'ai.trigger.updated 恰 1 条');
  assert.deepEqual(
    [...((updatedAudits[0].detail as Record<string, unknown>).changedFields as string[])].sort(),
    ['promptTemplate', 'schedule'],
  );
}

test('P13–P15 口述修改：字段级 diff、批准生效、非法修改拒绝', async (t) => {
  const fixture = makeFixture(t);
  // 先造一行（经提案执行链创建并批准）。
  const { triggerId } = await createViaProposal(fixture, CRON_BODY());
  const created = fixture.db
    .prepare('SELECT * FROM ai_workbench_triggers WHERE id = ?')
    .get(triggerId) as Record<string, unknown>;
  assert.ok(created.id);
  await assertUpdateApproved(fixture, triggerId);
  await assertIllegalUpdateRejected(fixture, triggerId);
});

test('P16/P17 确认前变更 → failed/target_changed 与目标消失 → 生成时拒绝（Phase 1 状态机口径）', async (t) => {
  const fixture = makeFixture(t);
  const { triggerId } = await createViaProposal(fixture, CRON_BODY());
  await runTool(fixture, 'update_trigger', {
    id: triggerId,
    body: { promptTemplate: '变更检测模板' },
  });
  const { id, row } = latestPendingProposal(fixture.db);
  // P16（口径按 AC-08-4 修订，助理裁决 2026-12-27）：批准前直接改库 → 批准返回 200 +
  // 提案置执行失败不可重试、failure_kind=target_changed（Phase 1 既有状态机语义，无新 HTTP 409）。
  fixture.db
    .prepare('UPDATE ai_workbench_triggers SET prompt_template = ? WHERE id = ?')
    .run('确认前被改过的模板', triggerId);
  const conflict = (await fixture.service.approveProposal(
    id,
    { proposalRevision: row.proposal_revision, confirm: true },
    ACTOR,
  )) as {
    data: {
      status: string;
      failureKind?: string;
      retryable?: boolean;
      execResult?: { failureKind?: string };
    };
  };
  assert.equal(conflict.data.status, 'failed');
  const failedRow = getProposal(fixture.db, id);
  assert.ok(failedRow);
  assert.equal(failedRow.retryable, 0, '不可重试');
  assert.ok(
    String(failedRow.exec_result ?? '').includes('target_changed') ||
      failedRow.failure_kind === 'target_changed',
    '失败类别 target_changed',
  );
  // P17：目标消失。
  fixture.db.prepare('DELETE FROM ai_workbench_triggers WHERE id = ?').run(triggerId);
  await runTool(fixture, 'update_trigger', {
    id: triggerId,
    body: { promptTemplate: '目标消失场景' },
  });
  const missing = fixture.db
    .prepare(
      "SELECT id, payload FROM ai_workbench_proposals WHERE target_type = 'trigger' AND status IN ('pending','awaiting_approval') ORDER BY id DESC LIMIT 1",
    )
    .get() as { id: number } | undefined;
  // 目标不存在时生成即拒绝（dryRun notFoundTarget），不落提案。
  assert.equal(missing, undefined, '目标已存在的修改在生成时拒绝、不落提案');
});

/** P21/P24：确认批准 → 快照落库（白名单）→ 行删除 → deleted 恰 1 条 → 外键置空保留类型。 */
async function assertDeleteExecuted(
  fixture: Fixture,
  proposalId: number,
  revision: number,
  triggerId: number,
): Promise<void> {
  const result = (await fixture.service.approveProposal(
    proposalId,
    { proposalRevision: revision, confirm: true },
    ACTOR,
  )) as {
    data: { status: string };
  };
  assert.equal(result.data.status, 'completed');
  assert.equal(
    (
      fixture.db
        .prepare('SELECT COUNT(*) AS n FROM ai_workbench_triggers WHERE id = ?')
        .get(triggerId) as { n: number }
    ).n,
    0,
    '行被删除',
  );
  const deletedProposal = getProposal(fixture.db, proposalId);
  assert.ok(deletedProposal);
  assert.ok(deletedProposal.snapshot_json, '执行前快照落库');
  assert.ok(!String(deletedProposal.snapshot_json).includes('webhook_token'), '快照不含令牌列');
  assert.deepEqual(
    auditActionsOf(fixture).filter((action) => action === TRIGGER_AUDIT_ACTIONS.deleted),
    [TRIGGER_AUDIT_ACTIONS.deleted],
    'ai.trigger.deleted 恰 1 条',
  );
  const run = fixture.db
    .prepare('SELECT trigger_id, trigger_type FROM ai_workbench_runs WHERE trigger_type = ?')
    .get('cron') as { trigger_id: number | null; trigger_type: string | null };
  assert.equal(run.trigger_id, null, 'P24：trigger_id 置空');
  assert.equal(run.trigger_type, 'cron', 'P24：trigger_type 保留');
}

test('P19–P21/P24 口述删除：确认矩阵、快照落库、外键行为（trigger_id 置空、trigger_type 保留）', async (t) => {
  const fixture = makeFixture(t);
  const { triggerId } = await createViaProposal(fixture, CRON_BODY());
  // 受控运行行指向该触发器（AC-09-6）。
  fixture.db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, source, agent_reason, input, title, model, trigger_id, trigger_type, created_at) VALUES (NULL, 'conversation', 'auto', 'i', 't', 'm', ?, 'cron', 0)",
    )
    .run(triggerId);
  const { id, row } = await assertConfirmMatrix(fixture, triggerId);
  await assertDeleteExecuted(fixture, id, row.proposal_revision, triggerId);
});

test('P25 同名双提案：第二张批准时预检不通过、表仍 1 行、无第二条创建审计', async (t) => {
  const fixture = makeFixture(t);
  const body = () => ({
    body: {
      name: `${PREFIX}同名`,
      type: 'cron',
      schedule: '0 8 * * *',
      promptTemplate: '同名模板',
    },
  });
  // 两张同名提案都在第一张批准前生成（生成时预检查不到未落库的同名行）→
  // 依次批准：第一张成功；第二张批准时 dryRun 复核命中同名（DB UNIQUE 是最终仲裁）。
  await runTool(fixture, 'create_trigger', body());
  const first = latestPendingProposal(fixture.db);
  await runTool(fixture, 'create_trigger', body());
  const secondBefore = fixture.db
    .prepare(
      "SELECT id FROM ai_workbench_proposals WHERE target_type = 'trigger' AND status IN ('pending','awaiting_approval') ORDER BY id ASC",
    )
    .all() as Array<{ id: number }>;
  assert.equal(secondBefore.length, 2, '两张同名提案并存（并发批准交错窗口的前置）');
  await fixture.service.approveProposal(
    first.id,
    { proposalRevision: first.row.proposal_revision, confirm: true },
    ACTOR,
  );
  const second = latestPendingProposal(fixture.db);
  assert.notEqual(second.id, first.id, '第二张同名提案已落库');
  const secondResult = (await fixture.service.approveProposal(
    second.id,
    { proposalRevision: second.row.proposal_revision, confirm: true },
    ACTOR,
  )) as {
    data: { status: string };
  };
  assert.equal(secondResult.data.status, 'failed', '第二张批准时预检/执行失败');
  const secondRow = getProposal(fixture.db, second.id);
  assert.ok(secondRow);
  assert.equal(secondRow.retryable, 0, '不可重试');
  assert.equal(
    (fixture.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_triggers').get() as { n: number })
      .n,
    1,
    '表中仍 1 行',
  );
  assert.equal(
    auditActionsOf(fixture).filter((action) => action === TRIGGER_AUDIT_ACTIONS.created).length,
    1,
    '无第二条 ai.trigger.created',
  );
});

/** P15：带 type / enabled / 无实际变化的修改均在生成时拒绝、不落提案。 */
async function assertIllegalUpdateRejected(fixture: Fixture, triggerId: number): Promise<void> {
  await runTool(fixture, 'update_trigger', { id: triggerId, body: { type: 'event' } });
  await runTool(fixture, 'update_trigger', { id: triggerId, body: { enabled: false } });
  await runTool(fixture, 'update_trigger', { id: triggerId, body: { schedule: '0 9 * * *' } });
  const stillPending = fixture.db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE target_type = 'trigger' AND status IN ('pending','awaiting_approval')",
    )
    .get() as { n: number };
  assert.equal(stillPending.n, 0, '非法修改不落提案');
}

/** P20 确认矩阵：delete 类缺严格真值 confirm → 422，状态不变、不新增触发器审计、对象仍在。 */
async function assertConfirmMatrix(
  fixture: Fixture,
  triggerId: number,
): Promise<{
  id: number;
  row: NonNullable<ReturnType<typeof getProposal>>;
  triggerAuditsBefore: number;
}> {
  await runTool(fixture, 'delete_trigger', { id: triggerId });
  const { id, row } = latestPendingProposal(fixture.db);
  assert.equal(row.kind, 'delete');
  assert.equal(row.risk, 'delete');
  assert.equal(row.status, 'awaiting_approval');
  await assert.rejects(
    () =>
      fixture.service.approveProposal(
        id,
        { proposalRevision: row.proposal_revision, confirm: false },
        ACTOR,
      ),
    /422|确认/u,
    '非严格真值 422 explicit_confirmation_required',
  );
  const stateAfterReject = fixture.db
    .prepare('SELECT status FROM ai_workbench_proposals WHERE id = ?')
    .get(id) as {
    status: string;
  };
  assert.equal(stateAfterReject.status, 'awaiting_approval', '确认失败状态不变');
  const triggerAuditsBefore = auditActionsOf(fixture).filter((action) =>
    action.startsWith('ai.trigger.'),
  ).length;
  const stillThere = fixture.db
    .prepare('SELECT COUNT(*) AS n FROM ai_workbench_triggers')
    .get() as { n: number };
  assert.equal(stillThere.n, 1, '确认失败对象仍在');
  const triggerAuditsAfter = auditActionsOf(fixture).filter((action) =>
    action.startsWith('ai.trigger.'),
  ).length;
  assert.equal(triggerAuditsAfter, triggerAuditsBefore, '确认失败不新增触发器审计');
  return { id, row, triggerAuditsBefore };
}

/** P26 停用：enabled 变 0、其余字段不变、ai.trigger.disabled 恰 1 条且 detail 记目标状态。 */
async function assertDisableFlow(
  fixture: Fixture,
  triggerId: number,
  beforeRow: Record<string, unknown>,
): Promise<void> {
  await runTool(fixture, 'toggle_trigger', { id: triggerId, enabled: false });
  const { id, row } = latestPendingProposal(fixture.db);
  assert.equal(row.kind, 'toggle');
  assert.equal(row.risk, 'write');
  assert.equal(row.status, 'awaiting_approval');
  const disable = (await fixture.service.approveProposal(
    id,
    { proposalRevision: row.proposal_revision, confirm: true },
    ACTOR,
  )) as {
    data: { status: string };
  };
  assert.equal(disable.data.status, 'completed');
  const afterDisable = fixture.db
    .prepare('SELECT * FROM ai_workbench_triggers WHERE id = ?')
    .get(triggerId) as Record<string, unknown>;
  assert.equal(afterDisable.enabled, 0);
  for (const key of Object.keys(beforeRow)) {
    if (key === 'enabled' || key === 'updated_at') continue;
    assert.deepEqual(afterDisable[key], beforeRow[key], `启停不改 ${key}`);
  }
  const disabledAudits = fixture.audit.filter(
    (entry) => entry.action === TRIGGER_AUDIT_ACTIONS.disabled,
  );
  assert.equal(disabledAudits.length, 1, 'ai.trigger.disabled 恰 1 条');
  assert.equal((disabledAudits[0].detail as Record<string, unknown>).targetEnabled, false);
  assert.ok(!auditActionsOf(fixture).includes(TRIGGER_AUDIT_ACTIONS.updated), '启停不写修改动作');
}

/** P27 启用：ai.trigger.enabled 恰 1 条。 */
async function assertEnableFlow(fixture: Fixture, triggerId: number): Promise<void> {
  await runTool(fixture, 'toggle_trigger', { id: triggerId, enabled: true });
  const enableProposal = latestPendingProposal(fixture.db);
  const enable = (await fixture.service.approveProposal(
    enableProposal.id,
    { proposalRevision: enableProposal.row.proposal_revision, confirm: true },
    ACTOR,
  )) as { data: { status: string } };
  assert.equal(enable.data.status, 'completed');
  assert.equal(
    auditActionsOf(fixture).filter((action) => action === TRIGGER_AUDIT_ACTIONS.enabled).length,
    1,
    'ai.trigger.enabled 恰 1 条',
  );
}

/** P28：同状态再启停在生成时拒绝、不落提案。 */
async function assertSameStateRejected(fixture: Fixture, triggerId: number): Promise<void> {
  await runTool(fixture, 'toggle_trigger', { id: triggerId, enabled: true });
  assert.equal(
    (
      fixture.db
        .prepare(
          "SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE target_type = 'trigger' AND status IN ('pending','awaiting_approval')",
        )
        .get() as { n: number }
    ).n,
    0,
    '同状态启停在生成时拒绝、不落提案',
  );
}

test('P26–P28 口述启停：两动作恰一条、同状态生成时拒绝、其余字段不变', async (t) => {
  const fixture = makeFixture(t);
  const { triggerId } = await createViaProposal(fixture, CRON_BODY());
  const created = fixture.db
    .prepare('SELECT * FROM ai_workbench_triggers WHERE id = ?')
    .get(triggerId) as Record<string, unknown>;
  await assertDisableFlow(fixture, triggerId, created);
  await assertEnableFlow(fixture, triggerId);
  await assertSameStateRejected(fixture, triggerId);
});

test('M12 运行时负面断言：本批全程无触发器来源运行、last_fired_at 全空、无 fired 审计', async (t) => {
  const fixture = makeFixture(t);
  const { row: created } = await createViaProposal(fixture, {
    body: {
      name: `${PREFIX}每分钟`,
      type: 'cron',
      schedule: '* * * * *',
      promptTemplate: '高频模板',
    },
  });
  assert.equal(created.enabled, 1);
  // 观察窗（受控推进）：无调度器，跨周期后仍无任何触发器运行。
  await new Promise((resolve) => setTimeout(resolve, 60));
  const triggerRuns = fixture.db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_runs WHERE trigger_id IS NOT NULL OR source = 'trigger'",
    )
    .get() as { n: number };
  assert.equal(triggerRuns.n, 0, '触发器来源运行 0 行');
  const fired = fixture.audit.filter((entry) => String(entry.action).startsWith('ai.trigger.'));
  assert.ok(
    fired.every((entry) => entry.action !== 'ai.trigger.fired' + ''),
    '无 fired 审计',
  );
  const fresh = fixture.db
    .prepare('SELECT last_fired_at FROM ai_workbench_triggers')
    .all() as Array<{ last_fired_at: unknown }>;
  assert.ok(
    fresh.every((row) => row.last_fired_at === null),
    'last_fired_at 全空',
  );
});

// ---------------------------------------------------------------------------
// MAJ-4：脱敏保真断言 + 直接构造 payload 后批准（T3-03 / T3-04 / T3-05 验证方法落地）
// ---------------------------------------------------------------------------

/** MAJ-4(3) 前置：绕过分发器直接插入提案行（模拟「绕过生成路径构造非法请求体」）。 */
function insertDirectProposal(
  db: PlatformDatabase,
  input: {
    toolName: string;
    payload: Record<string, unknown>;
    kind: 'create' | 'update';
    risk: 'write' | 'delete';
  },
): { id: number; revision: number } {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_proposals
         (number_text, run_id, conversation_id, tool_name, operation_id, method, path, capability_hash,
          kind, target_type, target_id, target_revision, target_fingerprint, title, payload, summary,
          risk, elevated, status, proposal_revision, origin, created_by, created_at, updated_at)
       VALUES ('PB-DIRECT', NULL, NULL, ?, ?, ?, ?, ?, ?, 'trigger', NULL, NULL, NULL, '直接构造探针', ?, '直接构造探针', ?, 0, 'pending', 1, '[]', 'direct', 0, 0)`,
    )
    .run(
      input.toolName,
      TRIGGER_WRITE_TOOL_OPERATIONS[input.toolName as keyof typeof TRIGGER_WRITE_TOOL_OPERATIONS]
        .operationId,
      TRIGGER_WRITE_TOOL_OPERATIONS[input.toolName as keyof typeof TRIGGER_WRITE_TOOL_OPERATIONS]
        .method,
      TRIGGER_WRITE_TOOL_OPERATIONS[input.toolName as keyof typeof TRIGGER_WRITE_TOOL_OPERATIONS]
        .path,
      SCHEMA_HASH,
      input.kind,
      JSON.stringify(input.payload),
      input.risk,
    );
  const id = Number(info.lastInsertRowid);
  db.prepare('UPDATE ai_workbench_proposals SET number_text = ? WHERE id = ?').run(
    proposalNumber(id),
    id,
  );
  return { id, revision: 1 };
}

test('MAJ-4(1) 保真：模板含 Bearer / token URL / api_key JSON → 生成被拒且信封为固定文案', async (t) => {
  const fixture = makeFixture(t);
  for (const [label, promptTemplate] of [
    ['Bearer 凭据', '调用上游时带 Bearer abc123 与真实令牌样式的说明'],
    ['token URL', '请求 https://upstream.invalid/hook?token=secret-value 并汇总结果'],
    ['api_key JSON', '把 {"api_key":"sk-real-value"} 发给值班角色'],
  ] as const) {
    // 组件级：同一域入口（createProposalDraft，生成路径唯一入口）抛保真固定文案。
    assert.throws(
      () =>
        createProposalDraft(fixture.stackExecutor, {
          toolName: 'create_trigger',
          capability: {
            risk: 'write',
            elevated: 0,
            schema_hash: SCHEMA_HASH,
            method: 'POST',
            path: 'tool:trigger/create',
            operation_id: 'aiWorkbenchToolTriggerCreate',
          },
          args: {
            body: {
              name: `${PREFIX}保真-${label}`,
              type: 'cron',
              schedule: '0 8 * * *',
              promptTemplate,
            },
          },
          runContext: { runId: 0, actor: ACTOR.username },
        }),
      (error: unknown) =>
        error instanceof ProposalValidationError && error.message === SANITIZATION_FIDELITY_MESSAGE,
      `${label} 生成被拒且失败信封为固定文案「${SANITIZATION_FIDELITY_MESSAGE}」`,
    );
  }
  // 端到端：同一模板走真实链路生成被拒、不落提案、不写触发器审计（运行事件摘要按
  // T16-05 只记固定分类，不携带原始文案——对模型的信封由上面组件级断言锁定）。
  for (const [label, promptTemplate] of [
    ['Bearer 凭据', '调用上游时带 Bearer abc123 与真实令牌样式的说明'],
    ['token URL', '请求 https://upstream.invalid/hook?token=secret-value 并汇总结果'],
    ['api_key JSON', '把 {"api_key":"sk-real-value"} 发给值班角色'],
  ] as const) {
    await runTool(fixture, 'create_trigger', {
      body: { name: `${PREFIX}保真-${label}`, type: 'cron', schedule: '0 8 * * *', promptTemplate },
    });
    assert.equal(
      (
        fixture.db
          .prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE target_type = ?')
          .get('trigger') as { n: number }
      ).n,
      0,
      `${label} 模板不落提案`,
    );
    assert.ok(
      !auditActionsOf(fixture).some((action) => action.startsWith('ai.trigger.')),
      `${label} 生成被拒不写触发器审计`,
    );
  }
});

test('MAJ-4(2) 保真：干净模板经服务端口详情与提案视图（HTTP 同源投影）逐字节等于入参', async (t) => {
  const fixture = makeFixture(t);
  await runTool(fixture, 'create_trigger', CRON_BODY());
  const { id, row } = latestPendingProposal(fixture.db);
  const approve = (await fixture.service.approveProposal(
    id,
    { proposalRevision: row.proposal_revision, confirm: true },
    ACTOR,
  )) as {
    data: { status: string };
  };
  assert.equal(approve.data.status, 'completed');
  // 触发器详情（服务端口，路由同投影）模板逐字节等于入参。
  const triggerRowId = (
    fixture.db.prepare('SELECT id FROM ai_workbench_triggers LIMIT 1').get() as { id: number }
  ).id;
  const detail = fixture.service.getTrigger(triggerRowId);
  assert.ok(detail, '触发器详情应存在');
  assert.equal(
    detail.promptTemplate,
    CRON_BODY().body.promptTemplate,
    '模板逐字节等于入参（无脱敏改写）',
  );
  // 提案详情（HTTP 视图同源）payload.body.promptTemplate 逐字节等于入参。
  const fresh = getProposal(fixture.db, id);
  assert.ok(fresh);
  const payload = JSON.parse(fresh.payload) as { body: Record<string, unknown> };
  assert.equal(payload.body.promptTemplate, CRON_BODY().body.promptTemplate);
  const view = viewOf(fresh, true);
  const viewPayload = view.payload as { body: Record<string, unknown> };
  assert.equal(viewPayload.body.promptTemplate, CRON_BODY().body.promptTemplate);
});

const DIRECT_PAYLOAD_CASES: ReadonlyArray<{
  label: string;
  toolName: string;
  kind: 'create' | 'update';
  risk: 'write' | 'delete';
  payload: Record<string, unknown>;
}> = Object.freeze([
  {
    label: 'type=webhook',
    toolName: 'create_trigger',
    kind: 'create',
    risk: 'write',
    payload: { body: { name: `${PREFIX}直构webhook`, type: 'webhook', promptTemplate: '模板' } },
  },
  {
    label: 'webhook_token 键',
    toolName: 'create_trigger',
    kind: 'create',
    risk: 'write',
    payload: {
      body: {
        name: `${PREFIX}直构令牌`,
        type: 'cron',
        schedule: '0 8 * * *',
        promptTemplate: '模板',
        webhook_token: 'x',
      },
    },
  },
  {
    label: '互斥违例',
    toolName: 'create_trigger',
    kind: 'create',
    risk: 'write',
    payload: {
      body: {
        name: `${PREFIX}直构互斥`,
        type: 'event',
        eventKey: 'a.b',
        schedule: '0 8 * * *',
        promptTemplate: '模板',
      },
    },
  },
  {
    label: '非法 cron',
    toolName: 'create_trigger',
    kind: 'create',
    risk: 'write',
    payload: {
      body: {
        name: `${PREFIX}直构cron`,
        type: 'cron',
        schedule: '* * * * * *',
        promptTemplate: '模板',
      },
    },
  },
  {
    label: 'enabled 键',
    toolName: 'create_trigger',
    kind: 'create',
    risk: 'write',
    payload: {
      body: {
        name: `${PREFIX}直构enabled`,
        type: 'cron',
        schedule: '0 8 * * *',
        promptTemplate: '模板',
        enabled: true,
      },
    },
  },
  {
    label: 'update 带 type',
    toolName: 'update_trigger',
    kind: 'update',
    risk: 'write',
    payload: { id: '@UPDATE_TARGET_ID@', body: { type: 'event', promptTemplate: '模板' } },
  },
]);

/** 实例化用例集：把 update 用例的目标 id 替换为真实存在的行（复验 3：目标行必须存在）。 */
function instantiateDirectPayloadCases(updateTargetId: number): Array<{
  label: string;
  toolName: string;
  kind: 'create' | 'update';
  risk: 'write' | 'delete';
  payload: Record<string, unknown>;
}> {
  return DIRECT_PAYLOAD_CASES.map((item) =>
    item.payload.id === '@UPDATE_TARGET_ID@'
      ? { ...item, payload: { ...item.payload, id: updateTargetId } }
      : item,
  );
}

/** 单个直接构造用例：批准 → dryRun 拒绝、不可重试、表零变化、无创建审计。 */
async function assertDirectPayloadRejected(
  fixture: Fixture,
  item: (typeof DIRECT_PAYLOAD_CASES)[number],
): Promise<void> {
  const before = fixture.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_triggers').get() as {
    n: number;
  };
  const direct = insertDirectProposal(fixture.db, item);
  const auditBefore = auditActionsOf(fixture).filter((action) =>
    action.startsWith('ai.trigger.'),
  ).length;
  const approve = (await fixture.service.approveProposal(
    direct.id,
    // M-6 后 write 类提案 elevated=true → 需 confirm 才能走到 dryRun 校验（本用意图即 dryRun 拒）。
    { proposalRevision: direct.revision, confirm: true },
    ACTOR,
  )) as {
    data: { status: string };
  };
  assert.equal(
    approve.data.status,
    'failed',
    `${item.label} 直接构造 payload 批准时被 dryRun 拒绝`,
  );
  const failedRow = getProposal(fixture.db, direct.id);
  assert.ok(failedRow);
  assert.equal(failedRow.retryable, 0, `${item.label} 不可重试`);
  const after = fixture.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_triggers').get() as {
    n: number;
  };
  assert.equal(after.n, before.n, `${item.label} 表零变化`);
  const auditAfter = auditActionsOf(fixture).filter((action) =>
    action.startsWith('ai.trigger.'),
  ).length;
  assert.equal(auditAfter, auditBefore, `${item.label} 无创建审计`);
  fixture.db.prepare('DELETE FROM ai_workbench_proposals WHERE id = ?').run(direct.id);
}

test('MAJ-4(3) 直接构造 payload 后批准：dryRun 拒绝、表零变化、无创建审计', async (t) => {
  const fixture = makeFixture(t);
  // 复验 3：先真实创建一行（update 用例的目标行必须存在，使「带 type」真正命中禁键规则）。
  const { triggerId: updateTargetId } = await createViaProposal(fixture, CRON_BODY());
  for (const item of instantiateDirectPayloadCases(updateTargetId)) {
    await assertDirectPayloadRejected(fixture, item);
  }
  // 目标行仍在（update 用例被禁键规则拒绝、未执行写入）。
  assert.ok(
    (
      fixture.db
        .prepare('SELECT COUNT(*) AS n FROM ai_workbench_triggers WHERE id = ?')
        .get(updateTargetId) as { n: number }
    ).n === 1,
    'update 目标行仍在（禁键拒绝未执行写入）',
  );
});

test('MAJ-4(4) 声明卫生：四工具 schema 全部属性名经 sanitizeValue 脱敏稳定（含嵌套 JSON 字段键）', async () => {
  for (const tool of TRIGGER_WRITE_TOOL_NAMES) {
    const schema = TRIGGER_WRITE_TOOL_INPUT_SCHEMAS[tool];
    const clean = sanitizeValue(schema);
    assert.equal(
      stableStringify(clean),
      stableStringify(schema),
      `${tool} 的入参 schema 经 sanitizeValue 后深度不变（属性名脱敏稳定）`,
    );
    // 逐键复扫：所有属性名（含嵌套 JSON 字段的键）不含凭据 / 地址词根样式。
    const collectKeys = (node: unknown, into: Set<string>): void => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) return;
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        into.add(key);
        collectKeys(value, into);
      }
    };
    const keys = new Set<string>();
    collectKeys(schema, keys);
    for (const key of keys) {
      assert.ok(
        !/token|secret|password|credential|apikey|authorization|url|host|endpoint/i.test(
          key.replace(/[^a-z]/gi, ''),
        ),
        `${tool} 属性名 ${key} 不含凭据 / 地址词根样式`,
      );
    }
  }
});

test('MIN-2 成功创建后的批末终检：全表 webhook 行 0、webhook_token 非空行 0（非空库语境）', async (t) => {
  const fixture = makeFixture(t);
  // 前置：真实成功创建（存在启用行）。
  await createViaProposal(fixture, CRON_BODY());
  assert.ok(
    (fixture.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_triggers').get() as { n: number })
      .n >= 1,
    '非空库前置成立',
  );
  assert.equal(
    (
      fixture.db
        .prepare(
          "SELECT COUNT(*) AS n FROM ai_workbench_triggers WHERE type = 'webhook' OR webhook_token IS NOT NULL",
        )
        .get() as { n: number }
    ).n,
    0,
    '批末终检：webhook 行 0、令牌非空行 0',
  );
});

// ---------------------------------------------------------------------------
// 测试返工 B-1：真实 HTTP 端到端（带嵌套 JSON 字段的提案全链，覆盖 P1–P7 直调盲区）
// ---------------------------------------------------------------------------

/** 经 insertProposal 直插一张带嵌套 delivery / dedupe 的触发器创建提案（含 diff）。 */
function seedNestedProposal(db: PlatformDatabase): { id: number; number: string } {
  // 执行链的能力复核（T11-05）需要 create_trigger 行 enabled=1 且 schema_hash 一致。
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
        enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES ('create_trigger', 'aiWorkbenchToolTriggerCreate', 'POST', 'tool:trigger/create',
             '触发器写提案能力描述（不少于二十个字符的长度要求）', ?, 'write', 0,
             1, '[]', 'tool', ?, 0, 0, 0)`,
  ).run(JSON.stringify(TRIGGER_WRITE_TOOL_INPUT_SCHEMAS.create_trigger), SCHEMA_HASH);
  const nestedBody = {
    name: `${PREFIX}嵌套HTTP`,
    type: 'cron',
    schedule: '30 8 * * *',
    promptTemplate: '真实 HTTP 链路嵌套字段探针模板',
    delivery: { channelIds: [1, 2], deepLink: false },
    dedupe: { cooldownSeconds: 300, suppressDuplicate: true },
  };
  const row = insertProposal(db, {
    runId: null,
    conversationId: null,
    toolName: 'create_trigger',
    operationId: 'aiWorkbenchToolTriggerCreate',
    method: 'POST',
    path: 'tool:trigger/create',
    capabilityHash: SCHEMA_HASH,
    kind: 'create',
    targetType: 'trigger',
    targetId: null,
    targetRevision: null,
    targetFingerprint: null,
    title: '提案 PB-000000 · 新建 嵌套HTTP',
    payload: JSON.stringify({ body: nestedBody }),
    diffJson: JSON.stringify({ willCreate: nestedBody }),
    summary: '将创建触发器并启用（本批启用不执行调度，投递配置先存后用）',
    risk: 'write',
    elevated: false,
    origin: '[{"tool":"create_trigger","seq":0,"objectTypes":[]}]',
    createdBy: 'admin',
    now: 1_700_000_000_000,
  });
  return { id: row.id, number: proposalNumber(row.id) };
}

interface B1Context {
  app: Awaited<ReturnType<typeof createB3aApp>>['app'];
  db: Awaited<ReturnType<typeof createB3aApp>>['db'];
  cookie: string;
  seededId: number;
}

async function prepareB1(t: { after(fn: () => unknown): unknown }): Promise<B1Context> {
  const { app, db, dir } = await createB3aApp();
  t.after(async () => closeB3a({ app, db, dir }));
  const { cookie } = await setupAdmin(app);
  // M-7 补全（复审收尾）：创建路径校验渠道存在——该链引用渠道 1/2，预置启用渠道。
  db.prepare(
    "INSERT INTO notification_channels (name, type, enabled, events, config_encrypted, created_at, updated_at) VALUES ('b1wh1', 'webhook', 1, '[]', 'x', 0, 0)",
  ).run();
  db.prepare(
    "INSERT INTO notification_channels (name, type, enabled, events, config_encrypted, created_at, updated_at) VALUES ('b1wh2', 'webhook', 1, '[]', 'x', 0, 0)",
  ).run();
  const seeded = seedNestedProposal(db);
  return { app, db, cookie, seededId: seeded.id };
}

/** ① 列表：嵌套 diff 不再触发序列化 500（B-1 根因回归）。 */
async function assertB1List(context: B1Context): Promise<Record<string, unknown>> {
  const list = await context.app.inject({
    method: 'GET',
    url: '/api/v1/ai-workbench/proposals',
    headers: { cookie: context.cookie },
  });
  assert.equal(list.statusCode, 200, 'GET /proposals 应 200（B-1 根因：diff 嵌套数组值层）');
  const listed = list.json().data as Array<Record<string, unknown>>;
  const item = listed.find((row) => row.id === context.seededId) as Record<string, unknown>;
  assert.ok(item, '直插提案在列表中');
  assert.deepEqual((item.diff as Record<string, Record<string, unknown>>).willCreate.delivery, {
    channelIds: [1, 2],
    deepLink: false,
  });
  return item;
}

/** ② 详情：payload / diff 嵌套字段完整返回。 */
async function assertB1Detail(context: B1Context): Promise<void> {
  const detail = await context.app.inject({
    method: 'GET',
    url: `/api/v1/ai-workbench/proposals/${context.seededId}`,
    headers: { cookie: context.cookie },
  });
  assert.equal(detail.statusCode, 200, 'GET /proposals/{id} 应 200');
  const detailBody = detail.json().data as Record<string, unknown>;
  assert.deepEqual((detailBody.payload as { body: Record<string, unknown> }).body.delivery, {
    channelIds: [1, 2],
    deepLink: false,
  });
  assert.deepEqual((detailBody.diff as Record<string, Record<string, unknown>>).willCreate.dedupe, {
    cooldownSeconds: 300,
    suppressDuplicate: true,
  });
}

/** ③ 审批：执行完成、落库值与审计（B-1 原缺陷是已执行但响应 500）。 */
async function assertB1Approve(context: B1Context): Promise<void> {
  const approve = await context.app.inject({
    method: 'POST',
    url: `/api/v1/ai-workbench/proposals/${context.seededId}/approve`,
    headers: { cookie: context.cookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ proposalRevision: 1 }),
  });
  assert.equal(approve.statusCode, 200, 'POST approve 应 200（B-1 根因回归）');
  assert.equal((approve.json().data as { status: string }).status, 'completed', '审批执行完成');
  const created = context.db.prepare('SELECT * FROM ai_workbench_triggers').get() as Record<
    string,
    unknown
  >;
  assert.ok(created, '触发器已落库');
  assert.equal(created.name, `${PREFIX}嵌套HTTP`);
  assert.deepEqual(JSON.parse(String(created.delivery)), { channelIds: [1, 2], deepLink: false });
  assert.deepEqual(JSON.parse(String(created.dedupe)), {
    cooldownSeconds: 300,
    suppressDuplicate: true,
  });
  assert.equal(created.enabled, 1);
  assert.equal(created.created_by, 'proposal');
  assert.equal(created.webhook_token, null);
  assert.equal(created.last_fired_at, null);
  assert.equal(
    (
      context.db
        .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ai.trigger.created'")
        .get() as { n: number }
    ).n,
    1,
    'ai.trigger.created 恰 1 条（真实 HTTP 链路）',
  );
}

test('B-1 真实 HTTP 端到端：带嵌套 JSON 字段的提案列表 / 详情 / 审批全链 200（含执行落库）', async (t) => {
  const context = await prepareB1(t);
  await assertB1List(context);
  await assertB1Detail(context);
  await assertB1Approve(context);
});

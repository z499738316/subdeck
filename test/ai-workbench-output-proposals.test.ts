/*
 * 产出提案端到端（Phase 3 批次 1，AC-05/06/08/09/10/11）：
 * 真实链路（与触发器提案测试同款）：能力行（输出五件 enabled=1 + role_visibility 指定角色）→
 * 受控上游返回 tool_call → run-loop 调真实 dispatcher 写路径 → WriteToolPort → 提案落库 →
 * approveProposal 真实执行链（能力复核 → 预演复核 → 目标比对 → 快照 → 业务方法 → 域审计 → 回写）。
 * 覆盖：三类口述创建（含多行 Markdown 经真实分发链）、真实 HTTP 嵌套 definition/delivery（N2）、
 * 生成时拒绝、直接构造提案行、唯一兜底、口述修改（指纹排除列 / 确认前变更 / 目标消失 / 执行失败
 * 无半执行）、口述删除（二次确认矩阵 / 快照不含 content / 大 content / 快照超限失败）、口述启停与
 * 「可建不可执行」M12 负面断言、审计五动作恰一条与不记值。
 * 临时 DATA_DIR 用后清理；受控上游无真实 key；唯一前缀 aiout-p3b1-p-。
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
  isReadonlyListTool,
  TOOL_NAMES,
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_OPERATIONS,
  type ToolName,
} from '../src/modules/ai-workbench/tools/schemas.js';
import {
  WRITE_TOOL_DESCRIPTIONS,
  WRITE_TOOL_INPUT_SCHEMAS,
  WRITE_TOOL_OPERATIONS,
  type WriteToolName,
} from '../src/modules/ai-workbench/tools/write-schemas.js';
import {
  TRIGGER_WRITE_TOOL_DESCRIPTIONS,
  TRIGGER_WRITE_TOOL_INPUT_SCHEMAS,
  TRIGGER_WRITE_TOOL_NAMES,
  TRIGGER_WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/trigger-write-schemas.js';
import {
  OUTPUT_WRITE_TOOL_DESCRIPTIONS,
  OUTPUT_WRITE_TOOL_INPUT_SCHEMAS,
  OUTPUT_WRITE_TOOL_NAMES,
  OUTPUT_WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/output-write-schemas.js';
import { getProposal, insertProposal } from '../src/modules/ai-workbench/proposals/state.js';
import { viewOf } from '../src/modules/ai-workbench/proposals/proposal-view.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import {
  createProposalDraft,
  ProposalValidationError,
} from '../src/modules/ai-workbench/proposals/proposal-create.js';
import { createProposalDomains } from '../src/modules/ai-workbench/proposals/domains.js';
import { OUTPUT_AUDIT_ACTIONS } from '../src/modules/ai-workbench/outputs/audit.js';
import { insertOutput, OutputUniqueTitleError } from '../src/modules/ai-workbench/outputs/store.js';
import { OUTPUT_FINGERPRINT_FIELDS } from '../src/modules/ai-workbench/outputs/domain.js';
import { BACKGROUND_TASK_NAMES } from '../src/modules/b6a/tasks.js';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';
import type { PlatformDatabase } from '../src/types/db.js';

const ROLE = '通用助手';
const ACTOR: RequestActor = { username: 'admin', ip: '127.0.0.1', requestId: 'req-aiout' };
const PREFIX = 'aiout-p3b1-p-';
const SCHEMA_HASH = 'a'.repeat(64);
const FIXED_NOW = 1_700_000_000_000;

interface Fixture {
  db: PlatformDatabase;
  audit: Array<Record<string, unknown>>;
  warns: Array<{ message: string; fields?: unknown }>;
  service: ReturnType<typeof createAiWorkbenchService>;
  conversationId: number;
  calls: Array<Record<string, unknown>>;
  setAuditThrows(value: boolean): void;
  setScript(
    script: Array<{ content: string; toolCalls?: Array<{ name: string; args: unknown }> }>,
  ): void;
}

interface FixtureState {
  audit: Array<Record<string, unknown>>;
  warns: Array<{ message: string; fields?: unknown }>;
  calls: Array<Record<string, unknown>>;
  auditThrows: boolean;
  holder: {
    script: Array<{ content: string; toolCalls?: Array<{ name: string; args: unknown }> }>;
  };
}

function fixtureAuditWriter(state: FixtureState) {
  return {
    write: (entry: unknown) => {
      const item = entry as Record<string, unknown>;
      const action = String(item.action ?? '');
      if (state.auditThrows && action.startsWith('ai.output.')) {
        throw new Error('模拟产出域审计写入失败');
      }
      state.audit.push(item);
    },
  };
}

function buildFixtureService(
  db: PlatformDatabase,
  state: FixtureState,
  serviceHolder: { value?: ReturnType<typeof createAiWorkbenchService> },
): ReturnType<typeof createAiWorkbenchService> {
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
  return createAiWorkbenchService({
    db,
    audit: fixtureAuditWriter(state),
    warn: (message, fields) => {
      state.warns.push({ message, fields });
    },
    readAiConfig: () => ({
      baseUrl: 'https://upstream.invalid/v1',
      model: 'unit-model',
      apiKey: 'unit-key',
    }),
    fetchImpl: makeScriptFetch(state.holder, state.calls) as never,
    callTool: dispatcher,
    proposalDomains: makeDomainDeps(db) as never,
  });
}

function fakeResponse(payload: unknown) {
  return {
    status: 200,
    ok: true,
    text: async () => JSON.stringify(payload),
    clone: () => ({ body: null }),
  };
}

interface CapabilityIdentity {
  operationId: string;
  method: string;
  path: string;
  risk: string;
  elevated: boolean;
  source: string;
}

function capabilityDeclRow(
  tool: string,
  identity: CapabilityIdentity,
  description: string,
  inputSchema: unknown,
): Record<string, unknown> {
  return {
    toolName: tool,
    operationId: identity.operationId,
    method: identity.method,
    path: identity.path,
    description,
    inputSchemaJson: JSON.stringify(inputSchema),
    risk: identity.risk,
    elevated: identity.elevated,
    schemaHash: SCHEMA_HASH,
    source: identity.source,
  };
}

function seedCapabilities(db: PlatformDatabase): void {
  const rows = [
    ...Object.entries(TOOL_OPERATIONS).map(([tool, op]) =>
      capabilityDeclRow(
        tool,
        {
          ...op,
          risk: 'read',
          elevated: false,
          source: isReadonlyListTool(tool, 'read', 'tool') ? 'tool' : 'route',
        },
        TOOL_DESCRIPTIONS[tool as ToolName],
        TOOL_INPUT_SCHEMAS[tool as ToolName],
      ),
    ),
    ...Object.entries(WRITE_TOOL_OPERATIONS)
      .filter(([, op]) => op.source === 'route')
      .map(([tool, op]) =>
        capabilityDeclRow(
          tool,
          op,
          WRITE_TOOL_DESCRIPTIONS[tool as WriteToolName],
          WRITE_TOOL_INPUT_SCHEMAS[tool as WriteToolName],
        ),
      ),
    ...TRIGGER_WRITE_TOOL_NAMES.map((tool) =>
      capabilityDeclRow(
        tool,
        TRIGGER_WRITE_TOOL_OPERATIONS[tool],
        TRIGGER_WRITE_TOOL_DESCRIPTIONS[tool],
        TRIGGER_WRITE_TOOL_INPUT_SCHEMAS[tool],
      ),
    ),
    ...OUTPUT_WRITE_TOOL_NAMES.map((tool) =>
      capabilityDeclRow(
        tool,
        OUTPUT_WRITE_TOOL_OPERATIONS[tool],
        OUTPUT_WRITE_TOOL_DESCRIPTIONS[tool],
        OUTPUT_WRITE_TOOL_INPUT_SCHEMAS[tool],
      ),
    ),
  ];
  syncCapabilityRegistry(db, rows as never, FIXED_NOW);
  db.prepare(
    "UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = ? WHERE source = 'tool'",
  ).run(JSON.stringify([ROLE]));
  db.prepare('UPDATE ai_workbench_agents SET tool_policy = ? WHERE name = ?').run(
    JSON.stringify([...TOOL_NAMES]),
    ROLE,
  );
}

function seedOutputRefs(db: PlatformDatabase): void {
  const ts = '2026-01-01T00:00:00.000Z';
  const channel = db.prepare(
    `INSERT INTO notification_channels (id, name, type, enabled, config_encrypted, created_at, updated_at)
     VALUES (?, ?, 'webhook', 1, '', ?, ?)`,
  );
  for (const id of [1, 2, 3]) channel.run(id, `${PREFIX}渠道${id}`, ts, ts);
  db.prepare(
    `INSERT INTO status_page_events (id, title, status, created_at, updated_at, resolved_at)
     VALUES (21, ?, 'resolved', ?, ?, ?)`,
  ).run(`${PREFIX}测试事件`, ts, ts, ts);
}

function makeDomainDeps(db: PlatformDatabase): Record<string, unknown> {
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

function makeScriptFetch(
  state: {
    script: Array<{ content: string; toolCalls?: Array<{ name: string; args: unknown }> }>;
  },
  calls: Array<Record<string, unknown>>,
) {
  return (_input: unknown, init?: unknown) => {
    const init_ = init as { body?: unknown } | undefined;
    calls.push(JSON.parse(String(init_?.body ?? '{}')) as Record<string, unknown>);
    const next = state.script.shift() ?? { content: '完成' };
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

function makeFixture(
  t: { after(fn: () => unknown): unknown },
  options: { auditThrowsOnOutput?: boolean } = {},
): Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiout-p-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  seedCapabilities(db);
  seedOutputRefs(db);
  const state: FixtureState = {
    audit: [],
    warns: [],
    calls: [],
    auditThrows: options.auditThrowsOnOutput === true,
    holder: { script: [] },
  };
  const serviceHolder: { value?: ReturnType<typeof createAiWorkbenchService> } = {};
  const service = buildFixtureService(db, state, serviceHolder);
  const conversation = service.createConversation({ title: `${PREFIX}会话` });
  serviceHolder.value = service;
  return {
    db,
    audit: state.audit,
    warns: state.warns,
    service,
    conversationId: conversation.id,
    calls: state.calls,
    setAuditThrows: (value) => {
      state.auditThrows = value;
    },
    setScript: (script) => {
      state.holder.script = script;
    },
  };
}

async function runScript(
  fixture: Fixture,
  script: Array<{ content: string; toolCalls?: Array<{ name: string; args: unknown }> }>,
): Promise<void> {
  fixture.setScript(script);
  await fixture.service.sendMessage(
    fixture.conversationId,
    { content: `${PREFIX}口述`, agent: ROLE },
    ACTOR,
  );
  for (let index = 0; index < 80; index += 1) {
    const runs = fixture.db
      .prepare('SELECT status FROM ai_workbench_runs WHERE conversation_id = ?')
      .all(fixture.conversationId) as Array<{ status: string }>;
    if (runs.length > 0 && runs.every((run) => run.status !== 'running')) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('运行未在预期时间内结束');
}

async function runTool(
  fixture: Fixture,
  tool: string,
  args: Record<string, unknown>,
): Promise<void> {
  await runScript(fixture, [
    { content: '', toolCalls: [{ name: tool, args }] },
    { content: '已生成提案' },
  ]);
}

function latestOutputProposal(db: PlatformDatabase): {
  id: number;
  row: NonNullable<ReturnType<typeof getProposal>>;
} {
  const found = db
    .prepare(
      "SELECT id FROM ai_workbench_proposals WHERE target_type = 'output' AND status IN ('pending','awaiting_approval') ORDER BY id DESC LIMIT 1",
    )
    .get() as { id: number } | undefined;
  assert.ok(found, '应有待处理产出提案');
  const fresh = getProposal(db, found.id);
  assert.ok(fresh);
  return { id: found.id, row: fresh };
}

function outputProposalCount(db: PlatformDatabase): number {
  return (
    db
      .prepare("SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE target_type = 'output'")
      .get() as {
      n: number;
    }
  ).n;
}

function outputRows(db: PlatformDatabase): Array<Record<string, unknown>> {
  return db.prepare('SELECT * FROM ai_workbench_outputs ORDER BY id').all() as Array<
    Record<string, unknown>
  >;
}

function outputAuditActions(fixture: Fixture): string[] {
  return fixture.audit
    .map((entry) => String(entry.action))
    .filter((action) => action.startsWith('ai.output.'));
}

async function approveProposal(
  fixture: Fixture,
  id: number,
  options: { confirm?: unknown; revision?: number } = {},
): Promise<Record<string, unknown>> {
  const row = getProposal(fixture.db, id);
  assert.ok(row, '提案存在');
  const result = (await fixture.service.approveProposal(
    id,
    {
      proposalRevision: options.revision ?? row.proposal_revision,
      ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
    },
    ACTOR,
  )) as { data: Record<string, unknown> };
  return result.data;
}

const CREATE_REPORT = (title = `${PREFIX}周度 AI 费用报告`) => ({
  body: {
    title,
    type: 'report',
    definition: { reportKind: 'ai_cost', period: 'week' },
    schedule: '0 9 * * 1',
    delivery: { channelIds: [1, 2], deepLink: true },
  },
});
const CREATE_WIDGET = (title = `${PREFIX}流量 Top 设备`) => ({
  body: {
    title,
    type: 'widget',
    definition: { metrics: ['traffic.bytes'], display: { chart: 'bar', unit: 'TB' } },
  },
});
const CREATE_POSTMORTEM = (title = `${PREFIX}12-21 AI 网关 502 复盘`) => ({
  body: {
    title,
    type: 'postmortem',
    definition: {
      markdown: '# 12-21 AI 网关 502 复盘\n\n## 时间线\n- 09:00 发现 502 升高\n- 09:10 恢复',
      sourceEventId: 21,
    },
  },
});

async function createViaProposal(
  fixture: Fixture,
  args: { body: Record<string, unknown> },
): Promise<{ outputId: number; row: Record<string, unknown> }> {
  await runTool(fixture, 'create_output', args);
  const pending = latestOutputProposal(fixture.db);
  const result = await approveProposal(fixture, pending.id, { confirm: true });
  assert.equal(result.status, 'completed', '前置创建应执行完成');
  const title = String(args.body.title);
  const row = fixture.db
    .prepare('SELECT * FROM ai_workbench_outputs WHERE title = ?')
    .get(title) as Record<string, unknown> | undefined;
  assert.ok(row, '前置创建应落库');
  return { outputId: Number(row.id), row };
}

// ---------------------------------------------------------------------------
// AC-05：口述创建三类端到端（真实分发链）
// ---------------------------------------------------------------------------

interface CreateExpectation {
  toolArgs: { body: Record<string, unknown> };
  kind: string;
  expectedDefinition: Record<string, unknown>;
  expectedSchedule: string | null;
  expectedDelivery: Record<string, unknown>;
}

function assertOutputCreatedRow(
  row: Record<string, unknown>,
  expectation: CreateExpectation,
): void {
  assert.equal(row.type, expectation.toolArgs.body.type);
  assert.equal(row.title, expectation.toolArgs.body.title);
  assert.deepEqual(JSON.parse(String(row.definition)), expectation.expectedDefinition);
  assert.equal(row.schedule, expectation.expectedSchedule);
  assert.deepEqual(JSON.parse(String(row.delivery)), expectation.expectedDelivery);
  assert.equal(row.enabled, 1, '默认启用');
  assert.equal(row.created_by, 'proposal');
  assert.equal(row.content, null, 'content 本批恒空');
  assert.equal(row.last_generated_at, null, 'last_generated_at 本批恒空');
}

function createExpectations(): CreateExpectation[] {
  return [
    {
      toolArgs: CREATE_REPORT(),
      kind: 'report',
      expectedDefinition: { reportKind: 'ai_cost', period: 'week' },
      expectedSchedule: '0 9 * * 1',
      expectedDelivery: { channelIds: [1, 2], deepLink: true },
    },
    {
      toolArgs: CREATE_WIDGET(),
      kind: 'widget',
      expectedDefinition: {
        metrics: ['traffic.bytes'],
        range: '24h',
        display: { chart: 'bar', unit: 'TB' },
      },
      expectedSchedule: null,
      expectedDelivery: {},
    },
    {
      toolArgs: CREATE_POSTMORTEM(),
      kind: 'postmortem',
      expectedDefinition: {
        markdown: '# 12-21 AI 网关 502 复盘\n\n## 时间线\n- 09:00 发现 502 升高\n- 09:10 恢复',
        sourceEventId: 21,
      },
      expectedSchedule: null,
      expectedDelivery: {},
    },
  ];
}

async function assertCreatePending(
  fixture: Fixture,
  expectation: CreateExpectation,
  before: number,
  outputAuditBefore: number,
): Promise<{ id: number; row: NonNullable<ReturnType<typeof getProposal>> }> {
  await runTool(fixture, 'create_output', expectation.toolArgs);
  const pending = latestOutputProposal(fixture.db);
  const { row } = pending;
  assert.equal(outputRows(fixture.db).length, before, '未批准前产出表零变化');
  assert.equal(outputAuditActions(fixture).length, outputAuditBefore, '批准前无新增产出审计');
  assert.equal(row.kind, 'create');
  assert.equal(row.target_type, 'output');
  assert.equal(row.risk, 'write');
  assert.equal(row.elevated, 1, '三件写件标高危（AC-03 / AC-14 预期翻转）');
  assert.equal(row.status, 'awaiting_approval', '高危创建提案待审批');
  assert.match(row.number_text, /^PB-\d{6}$/);
  assert.ok(row.title.includes('新建'));
  assert.ok(row.title.includes(`产出「${String(expectation.toolArgs.body.title)}」`));
  assert.equal(row.target_id, null, '新建提案 target_id 为空且不序列化为 0');
  const payload = JSON.parse(row.payload) as Record<string, unknown>;
  assert.deepEqual(Object.keys(payload), ['body']);
  assert.deepEqual(payload.body, expectation.toolArgs.body);
  assert.deepEqual(JSON.parse(String(row.diff_json)), {
    willCreate: {
      title: expectation.toolArgs.body.title,
      type: expectation.toolArgs.body.type,
      definition: expectation.expectedDefinition,
      ...(expectation.expectedSchedule === null ? {} : { schedule: expectation.expectedSchedule }),
      delivery: expectation.expectedDelivery,
    },
  });
  assert.ok(row.summary.includes('产出并启用'));
  assert.equal(row.summary.includes('本批'), false, '摘要不含旧口径');
  assert.equal(row.summary.includes('不生成'), false);
  assert.equal(row.summary.includes('不投递'), false);
  assert.ok(row.origin.length > 0);
  assert.equal(viewOf(row, true).requiresConfirm, true, '高危创建提案要求二次确认');
  return pending;
}

async function assertCreateApproved(
  fixture: Fixture,
  pending: { id: number; row: NonNullable<ReturnType<typeof getProposal>> },
  expectation: CreateExpectation,
  before: number,
  auditStart: number,
): Promise<void> {
  assert.equal((await approveProposal(fixture, pending.id, { confirm: true })).status, 'completed');
  const created = outputRows(fixture.db).at(-1) as Record<string, unknown>;
  assert.equal(outputRows(fixture.db).length, before + 1, '批准后恰新增 1 行');
  assertOutputCreatedRow(created, expectation);
  assert.deepEqual(
    fixture.audit.slice(auditStart).map((entry) => String(entry.action)),
    [
      'ai.run.started',
      'ai.proposal.created',
      'ai.run.completed',
      'ai.proposal.approved',
      OUTPUT_AUDIT_ACTIONS.created,
      'ai.proposal.executed',
    ],
    '审计序列：运行两段 + 提案四段 + 产出创建',
  );
  const createdAudit = fixture.audit
    .slice(auditStart)
    .find((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.created) as {
    detail: Record<string, unknown>;
  };
  assert.deepEqual(
    Object.keys(createdAudit.detail).sort(),
    ['outputId', 'proposal', 'title', 'type', 'via'].sort(),
    'domain audit detail 白名单（+via/proposal）',
  );
  assert.ok(!JSON.stringify(createdAudit.detail).includes('时间线'), '审计 detail 不含复盘正文');
  const fresh = getProposal(fixture.db, pending.id);
  assert.equal(
    fresh?.target_id,
    String(created.id),
    'create_output 执行成功回写提案 target_id 为新产出编号（m5）',
  );
  await assert.rejects(
    () =>
      fixture.service.approveProposal(
        pending.id,
        { proposalRevision: fresh?.proposal_revision ?? 1, confirm: true },
        ACTOR,
      ),
    (error: { status?: number; extra?: { code?: string } }) =>
      error.status === 409 && error.extra?.code === 'proposal_revision_conflict',
    '重复批准 409',
  );
}

test('AC-05 口述创建三类：报告 / 看板（range 归一化）/ 复盘（多行正文经真实分发链）', async (t) => {
  const fixture = makeFixture(t);
  for (const expectation of createExpectations()) {
    const auditStart = fixture.audit.length;
    const before = outputRows(fixture.db).length;
    const outputAuditBefore = outputAuditActions(fixture).length;
    const pending = await assertCreatePending(fixture, expectation, before, outputAuditBefore);
    await assertCreateApproved(fixture, pending, expectation, before, auditStart);
  }
  const pm = fixture.db
    .prepare('SELECT definition FROM ai_workbench_outputs WHERE title = ?')
    .get(`${PREFIX}12-21 AI 网关 502 复盘`) as { definition: string };
  assert.equal(
    (JSON.parse(pm.definition) as { markdown: string }).markdown,
    (CREATE_POSTMORTEM().body.definition as { markdown: string }).markdown,
    '复盘正文逐字节等于入参（含 LF）',
  );
});

// ---------------------------------------------------------------------------
// AC-05-7 / N2：真实 HTTP 嵌套 definition / delivery
// ---------------------------------------------------------------------------

interface NestedProposalContext {
  app: Awaited<ReturnType<typeof createB3aApp>>['app'];
  db: Awaited<ReturnType<typeof createB3aApp>>['db'];
  cookie: string;
  widgetId: number;
  reportId: number;
}

function seedOutputCapabilityRow(db: PlatformDatabase, tool: 'create_output'): void {
  const identity = OUTPUT_WRITE_TOOL_OPERATIONS[tool];
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
        enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'write', 1, 1, '[]', 'tool', ?, 0, 0, 0)`,
  ).run(
    tool,
    identity.operationId,
    identity.method,
    identity.path,
    OUTPUT_WRITE_TOOL_DESCRIPTIONS[tool],
    JSON.stringify(OUTPUT_WRITE_TOOL_INPUT_SCHEMAS[tool]),
    SCHEMA_HASH,
  );
}

function insertOutputProposalRow(
  db: PlatformDatabase,
  input: {
    tool: 'create_output';
    body: Record<string, unknown>;
    kind?: 'create';
    now?: number;
  },
): number {
  const identity = OUTPUT_WRITE_TOOL_OPERATIONS[input.tool];
  const row = insertProposal(db, {
    runId: null,
    conversationId: null,
    toolName: input.tool,
    operationId: identity.operationId,
    method: identity.method,
    path: identity.path,
    capabilityHash: SCHEMA_HASH,
    kind: input.kind ?? 'create',
    targetType: 'output',
    targetId: null,
    targetRevision: null,
    targetFingerprint: null,
    title: '提案 PB-000000 · 新建 产出「嵌套 HTTP」',
    payload: JSON.stringify({ body: input.body }),
    diffJson: JSON.stringify({ willCreate: input.body }),
    summary: '将创建产出并启用：启用后按规则生成与投递',
    risk: 'write',
    elevated: true,
    origin: '[{"tool":"create_output","seq":0,"objectTypes":[]}]',
    createdBy: 'admin',
    now: input.now ?? FIXED_NOW,
  });
  return row.id;
}

async function prepareNestedHttp(t: {
  after(fn: () => unknown): unknown;
}): Promise<NestedProposalContext> {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { cookie } = await setupAdmin(context.app);
  seedOutputCapabilityRow(context.db, 'create_output');
  seedOutputRefs(context.db);
  const widgetBody = {
    title: `${PREFIX}嵌套看板`,
    type: 'widget',
    definition: {
      metrics: ['traffic.requests', 'traffic.errors'],
      display: { chart: 'bar', unit: '次' },
    },
  };
  const reportBody = {
    title: `${PREFIX}嵌套报表`,
    type: 'report',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: '30 8 * * *',
    delivery: { channelIds: [1, 2], deepLink: false },
  };
  const widgetId = insertOutputProposalRow(context.db, {
    tool: 'create_output',
    body: widgetBody,
    now: FIXED_NOW + 1,
  });
  const reportId = insertOutputProposalRow(context.db, {
    tool: 'create_output',
    body: reportBody,
    now: FIXED_NOW + 2,
  });
  return { app: context.app, db: context.db, cookie, widgetId, reportId };
}

function injectCookie(
  context: NestedProposalContext,
  method: 'GET' | 'POST',
  url: string,
  body?: Record<string, unknown>,
) {
  return context.app.inject({
    method,
    url,
    headers: {
      cookie: context.cookie,
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { payload: JSON.stringify(body) } : {}),
  });
}

test('AC-05-7 / N2 真实 HTTP：嵌套 definition / delivery 提案列表、详情、批准三处 200', async (t) => {
  const context = await prepareNestedHttp(t);
  const list = await injectCookie(context, 'GET', '/api/v1/ai-workbench/proposals');
  assert.equal(list.statusCode, 200, '提案列表 200');
  const items = list.json().data as Array<Record<string, unknown>>;
  const widgetItem = items.find((item) => item.id === context.widgetId) as Record<string, unknown>;
  assert.ok(widgetItem, '嵌套 definition 提案在列表');
  const widgetDiff = widgetItem.diff as { willCreate: Record<string, unknown> };
  assert.deepEqual((widgetDiff.willCreate.definition as { display: unknown }).display, {
    chart: 'bar',
    unit: '次',
  });
  const reportItem = items.find((item) => item.id === context.reportId) as Record<string, unknown>;
  assert.deepEqual(
    (reportItem.diff as { willCreate: Record<string, unknown> }).willCreate.delivery,
    { channelIds: [1, 2], deepLink: false },
  );
  for (const id of [context.widgetId, context.reportId]) {
    const detail = await injectCookie(context, 'GET', `/api/v1/ai-workbench/proposals/${id}`);
    assert.equal(detail.statusCode, 200, '提案详情 200');
    const data = detail.json().data as { payload: { body: Record<string, unknown> } };
    assert.ok(data.payload.body.definition, '详情 payload 含 definition');
  }
  for (const id of [context.widgetId, context.reportId]) {
    const approve = await injectCookie(
      context,
      'POST',
      `/api/v1/ai-workbench/proposals/${id}/approve`,
      { proposalRevision: 1, confirm: true },
    );
    assert.equal(approve.statusCode, 200, '批准 200（嵌套载体序列化正常）');
    assert.equal((approve.json().data as { status: string }).status, 'completed');
  }
  const widget = context.db
    .prepare('SELECT * FROM ai_workbench_outputs WHERE title = ?')
    .get(`${PREFIX}嵌套看板`) as Record<string, unknown>;
  assert.deepEqual(JSON.parse(String(widget.definition)), {
    metrics: ['traffic.requests', 'traffic.errors'],
    range: '24h',
    display: { chart: 'bar', unit: '次' },
  });
  const report = context.db
    .prepare('SELECT * FROM ai_workbench_outputs WHERE title = ?')
    .get(`${PREFIX}嵌套报表`) as Record<string, unknown>;
  assert.deepEqual(JSON.parse(String(report.delivery)), { channelIds: [1, 2], deepLink: false });
  const createdAudits = context.db
    .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ai.output.created'")
    .get() as { n: number };
  assert.equal(createdAudits.n, 2, '真实 HTTP 批准后 ai.output.created 恰 2 条');
});

// ---------------------------------------------------------------------------
// AC-06：生成时拒绝（真实链）、直接构造提案行、唯一约束兜底
// ---------------------------------------------------------------------------

const DIRECT_INVALID_CASES: Array<{ label: string; body: Record<string, unknown> }> = [
  {
    label: '类型非法',
    body: {
      title: `${PREFIX}非法类型`,
      type: 'chart',
      definition: { metrics: ['traffic.requests'], display: { chart: 'line' } },
    },
  },
  {
    label: '互斥违例（widget 带 schedule）',
    body: {
      title: `${PREFIX}互斥违例`,
      type: 'widget',
      definition: { metrics: ['traffic.requests'], display: { chart: 'line' } },
      schedule: '0 9 * * *',
    },
  },
  {
    label: '缺必需键或含未知键',
    body: {
      title: `${PREFIX}定义缺键`,
      type: 'widget',
      definition: { metrics: ['traffic.requests'], sql: 'SELECT 1' },
    },
  },
  {
    label: '非法时间表达式',
    body: {
      title: `${PREFIX}非法表达式`,
      type: 'report',
      definition: { reportKind: 'ai_cost', period: 'week' },
      schedule: 'every monday',
    },
  },
  {
    label: '带 enabled 或 content 键',
    body: {
      title: `${PREFIX}禁键`,
      type: 'widget',
      definition: { metrics: ['traffic.requests'], display: { chart: 'line' } },
      enabled: true,
      content: 'x',
    },
  },
  {
    label: '复盘正文含凭据样式',
    body: {
      title: `${PREFIX}凭据复盘`,
      type: 'postmortem',
      definition: { markdown: '疑似凭据 Authorization: Bearer secret-abc' },
    },
  },
];

function generateRejectCases(baseline: { outputId: number; row: Record<string, unknown> }) {
  return [
    { tool: 'create_output', args: CREATE_WIDGET(baseline.row.title as string) },
    { tool: 'create_output', args: { body: { ...CREATE_WIDGET().body, schedule: '0 9 * * *' } } },
    { tool: 'create_output', args: { body: { ...CREATE_REPORT().body, schedule: undefined } } },
    { tool: 'create_output', args: { body: { ...CREATE_REPORT().body, schedule: '99 * * * *' } } },
    {
      tool: 'create_output',
      args: {
        body: {
          ...CREATE_WIDGET().body,
          definition: { metrics: ['traffic.requests'], display: { chart: 'line' }, sql: 'x' },
        },
      },
    },
    { tool: 'create_output', args: { body: { ...CREATE_WIDGET().body, enabled: true } } },
    {
      tool: 'create_output',
      args: {
        body: {
          ...CREATE_POSTMORTEM().body,
          definition: { markdown: '复盘见 https://example.com/link' },
        },
      },
    },
    { tool: 'update_output', args: { id: baseline.outputId, body: { type: 'report' } } },
    { tool: 'update_output', args: { id: baseline.outputId, body: { title: baseline.row.title } } },
    {
      tool: 'update_output',
      args: {
        id: baseline.outputId,
        body: { definition: { metrics: ['no.such.metric'], display: { chart: 'line' } } },
      },
    },
    { tool: 'update_output', args: { id: 999999, body: { title: `${PREFIX}不存在` } } },
  ];
}

test('AC-06 生成时拒绝（真实分发链）：非法值不落提案、表零变化、无产出审计', async (t) => {
  const fixture = makeFixture(t);
  const baseline = await createViaProposal(fixture, CREATE_WIDGET());
  const proposalCount = outputProposalCount(fixture.db);
  const auditBefore = outputAuditActions(fixture).length;
  for (const item of generateRejectCases(baseline)) {
    await runTool(fixture, item.tool, item.args);
    assert.equal(
      outputProposalCount(fixture.db),
      proposalCount,
      `${item.tool} 非法入参不得落提案：${JSON.stringify(item.args).slice(0, 80)}`,
    );
    assert.equal(outputRows(fixture.db).length, 1, '产出表零变化');
    assert.equal(outputAuditActions(fixture).length, auditBefore, '拒绝路径 0 条产出审计');
  }
});

test('AC-06-10 直接构造提案行：六组非法请求体批准时预检拒绝、不可重试、表零变化、无审计', async (t) => {
  const fixture = makeFixture(t);
  for (const item of DIRECT_INVALID_CASES) {
    const id = insertOutputProposalRow(fixture.db, {
      tool: 'create_output',
      body: item.body,
      now: FIXED_NOW + outputProposalCount(fixture.db) + 1,
    });
    const result = await approveProposal(fixture, id, { confirm: true });
    assert.equal(result.status, 'failed', `${item.label} 预演复核拒绝`);
    assert.equal(result.failureKind, 'validation_failed', `${item.label} 失败类别`);
    assert.equal(result.retryable, false, `${item.label} 不可重试`);
    const row = getProposal(fixture.db, id);
    assert.equal(row?.retryable, 0);
    assert.equal(outputRows(fixture.db).length, 0, `${item.label} 表零变化`);
    assert.deepEqual(outputAuditActions(fixture), [], `${item.label} 无产出审计`);
  }
});

test('AC-06-9 唯一约束兜底：同名双提案第二张批准失败不可重试；UNIQUE 冲突固定中文', async (t) => {
  const fixture = makeFixture(t);
  const args = CREATE_WIDGET(`${PREFIX}同名双提案`);
  await runTool(fixture, 'create_output', args);
  const first = latestOutputProposal(fixture.db);
  await runTool(fixture, 'create_output', args);
  const secondRow = fixture.db
    .prepare(
      "SELECT id FROM ai_workbench_proposals WHERE target_type = 'output' AND status IN ('pending','awaiting_approval') ORDER BY id DESC LIMIT 1",
    )
    .get() as { id: number };
  assert.notEqual(secondRow.id, first.id, '两张同标题提案均已落库');
  const firstResult = await approveProposal(fixture, first.id, { confirm: true });
  assert.equal(firstResult.status, 'completed');
  const second = await approveProposal(fixture, secondRow.id, { confirm: true });
  assert.equal(second.status, 'failed');
  assert.equal(second.failureKind, 'validation_failed');
  assert.equal(second.retryable, false, '不可重试');
  assert.equal(outputRows(fixture.db).length, 1, '表中仍只有 1 行');
  assert.equal(outputAuditActions(fixture).length, 1, '无第二条 ai.output.created');
  assert.ok(
    !JSON.stringify(second.execResult).includes('ai_workbench_outputs'),
    '失败结果不含表名/列名',
  );
  // 底层映射：UNIQUE 冲突固定中文（不含表名 / 列名 / SQL）。
  assert.throws(
    () =>
      insertOutput(fixture.db, {
        title: `${PREFIX}同名双提案`,
        type: 'widget',
        definition: '{}',
        schedule: null,
        delivery: '{}',
        createdBy: 'proposal',
        now: FIXED_NOW,
      }),
    (error: unknown) =>
      error instanceof OutputUniqueTitleError && error.message === '产出标题重复，无法保存',
    'UNIQUE 冲突映射固定中文',
  );
});

// ---------------------------------------------------------------------------
// AC-08：口述修改
// ---------------------------------------------------------------------------

function keysOfDetail(entry: Record<string, unknown> | undefined): string[] {
  return Object.keys((entry?.detail as Record<string, unknown>) ?? {}).sort();
}

function outputRowById(db: PlatformDatabase, id: number): Record<string, unknown> {
  return db.prepare('SELECT * FROM ai_workbench_outputs WHERE id = ?').get(id) as Record<
    string,
    unknown
  >;
}

async function proposeUpdate(
  fixture: Fixture,
  id: number,
  body: Record<string, unknown>,
): Promise<{ id: number; row: NonNullable<ReturnType<typeof getProposal>> }> {
  await runTool(fixture, 'update_output', { id, body });
  return latestOutputProposal(fixture.db);
}

test('AC-08a 报表订阅修改：字段级 diff、仅更新请求字段、审计 detail 只记字段名', async (t) => {
  const fixture = makeFixture(t);
  const report = await createViaProposal(fixture, CREATE_REPORT());
  const before = { ...report.row };
  const auditStart = fixture.audit.length;
  const proposal = await proposeUpdate(fixture, report.outputId, {
    schedule: '0 18 * * 5',
    delivery: { channelIds: [3], deepLink: false },
  });
  const row = proposal.row;
  assert.equal(row.kind, 'update');
  assert.equal(row.target_type, 'output');
  assert.equal(row.risk, 'write');
  assert.equal(row.elevated, 1, '修改件标高危');
  assert.equal(row.status, 'awaiting_approval');
  assert.equal(viewOf(row, true).requiresConfirm, true, '修改件要求二次确认');
  assert.ok(row.title.includes('修改') && row.title.includes('产出「'));
  assert.deepEqual(JSON.parse(String(row.diff_json)), {
    before: { schedule: before.schedule, delivery: JSON.parse(String(before.delivery)) },
    after: { schedule: '0 18 * * 5', delivery: { channelIds: [3], deepLink: false } },
  });
  assert.ok(row.target_fingerprint);
  assert.deepEqual(
    [...OUTPUT_FINGERPRINT_FIELDS].sort(),
    ['definition', 'delivery', 'enabled', 'schedule', 'title', 'type'].sort(),
  );
  assert.equal(
    (await approveProposal(fixture, proposal.id, { confirm: true })).status,
    'completed',
  );
  const after = outputRowById(fixture.db, report.outputId);
  assert.equal(after.schedule, '0 18 * * 5');
  assert.deepEqual(JSON.parse(String(after.delivery)), { channelIds: [3], deepLink: false });
  for (const field of [
    'title',
    'definition',
    'enabled',
    'created_by',
    'content',
    'last_generated_at',
  ]) {
    assert.deepEqual(after[field], before[field], `${field} 不变`);
  }
  assert.ok(Number(after.updated_at) >= Number(before.updated_at));
  const audits = fixture.audit
    .slice(auditStart)
    .filter((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.updated);
  assert.equal(audits.length, 1, 'ai.output.updated 恰 1 条');
  assert.deepEqual(
    keysOfDetail(audits[0] as Record<string, unknown>),
    ['changedFields', 'outputId', 'proposal', 'title', 'type', 'via'].sort(),
  );
  const detail = (audits[0] as { detail: Record<string, unknown> }).detail;
  assert.deepEqual(detail.changedFields, ['schedule', 'delivery']);
  assert.equal(JSON.stringify(detail).includes('0 18 * * 5'), false, '审计 detail 不记值');
  assert.equal(JSON.stringify(detail).includes('channelIds'), false);
});

test('AC-08b 复盘与看板修改：definition 整体对比并逐字节落库', async (t) => {
  const fixture = makeFixture(t);
  const postmortem = await createViaProposal(fixture, CREATE_POSTMORTEM());
  const widget = await createViaProposal(fixture, CREATE_WIDGET());
  const newMd = '## 新复盘\n\n- 10:00 复盘更新\n- 10:30 完成';
  const pmProposal = await proposeUpdate(fixture, postmortem.outputId, {
    definition: { markdown: newMd },
  });
  const pmDiff = JSON.parse(String(pmProposal.row.diff_json)) as {
    before: Record<string, unknown>;
    after: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(pmDiff.before), ['definition']);
  assert.deepEqual(pmDiff.after.definition, { markdown: newMd });
  assert.equal(
    (await approveProposal(fixture, pmProposal.id, { confirm: true })).status,
    'completed',
  );
  const pmAfter = outputRowById(fixture.db, postmortem.outputId);
  assert.equal((JSON.parse(String(pmAfter.definition)) as { markdown: string }).markdown, newMd);
  const widgetProposal = await proposeUpdate(fixture, widget.outputId, {
    definition: { metrics: ['ai.cost', 'traffic.requests'], display: { chart: 'stat' } },
  });
  assert.equal(
    (await approveProposal(fixture, widgetProposal.id, { confirm: true })).status,
    'completed',
  );
  const widgetAfter = outputRowById(fixture.db, widget.outputId);
  assert.deepEqual(JSON.parse(String(widgetAfter.definition)), {
    metrics: ['ai.cost', 'traffic.requests'],
    range: '24h',
    display: { chart: 'stat' },
  });
});

test('AC-08-4 指纹排除列：改动 last_generated_at / content 后修改提案仍可执行', async (t) => {
  const fixture = makeFixture(t);
  const widget = await createViaProposal(fixture, CREATE_WIDGET(`${PREFIX}指纹看板`));
  const pending = await proposeUpdate(fixture, widget.outputId, {
    title: `${PREFIX}指纹看板改`,
  });
  fixture.db
    .prepare(
      'UPDATE ai_workbench_outputs SET last_generated_at = 1700000009999, content = ? WHERE id = ?',
    )
    .run('受控生成物内容', widget.outputId);
  assert.equal((await approveProposal(fixture, pending.id, { confirm: true })).status, 'completed');
  const after = outputRowById(fixture.db, widget.outputId);
  assert.equal(after.title, `${PREFIX}指纹看板改`);
  assert.equal(after.last_generated_at, 1700000009999, 'last_generated_at 不被触碰');
  assert.equal(after.content, '受控生成物内容', 'content 不被触碰');
});

test('AC-08-5 确认前变更与目标消失：不可重试、固定失败原因与文案', async (t) => {
  const fixture = makeFixture(t);
  const widget = await createViaProposal(fixture, CREATE_WIDGET(`${PREFIX}确认前`));
  const changedProposal = await proposeUpdate(fixture, widget.outputId, {
    title: `${PREFIX}确认前改`,
  });
  fixture.db
    .prepare('UPDATE ai_workbench_outputs SET definition = ? WHERE id = ?')
    .run(
      JSON.stringify({ metrics: ['traffic.requests'], range: '7d', display: { chart: 'line' } }),
      widget.outputId,
    );
  const changed = await approveProposal(fixture, changedProposal.id, { confirm: true });
  assert.equal(changed.status, 'failed');
  assert.equal(changed.failureKind, 'target_changed');
  assert.equal(changed.retryable, false, '目标已变更不可重试');
  assert.ok(JSON.stringify(changed.execResult).includes('确认前'), '文案说明确认前有变更');
  assert.equal(outputRowById(fixture.db, widget.outputId).title, `${PREFIX}确认前`);
  const beforeCount = outputProposalCount(fixture.db);
  await runTool(fixture, 'update_output', {
    id: 999999,
    body: { title: `${PREFIX}目标不存在` },
  });
  assert.equal(outputProposalCount(fixture.db), beforeCount, '目标缺失生成时拒绝');
  const missingProposal = await proposeUpdate(fixture, widget.outputId, {
    title: `${PREFIX}将被删目标`,
  });
  fixture.db.prepare('DELETE FROM ai_workbench_outputs WHERE id = ?').run(widget.outputId);
  const missing = await approveProposal(fixture, missingProposal.id, { confirm: true });
  assert.equal(missing.status, 'failed');
  assert.equal(missing.retryable, false);
  assert.ok(JSON.stringify(missing.execResult).includes('目标对象不存在'));
});

test('AC-08-6 执行失败无半执行：SQLite 触发器注入 UPDATE 失败', async (t) => {
  const fixture = makeFixture(t);
  const survivor = await createViaProposal(fixture, CREATE_WIDGET(`${PREFIX}失败回滚`));
  const failProposal = await proposeUpdate(fixture, survivor.outputId, {
    title: `${PREFIX}失败回滚改`,
  });
  fixture.db.exec(
    `CREATE TRIGGER aiout_fail_update BEFORE UPDATE ON ai_workbench_outputs WHEN NEW.id = ${survivor.outputId} BEGIN SELECT RAISE(ABORT, 'boom'); END`,
  );
  const auditBefore = fixture.audit.filter(
    (entry) => entry.action === OUTPUT_AUDIT_ACTIONS.updated,
  ).length;
  const failResult = await approveProposal(fixture, failProposal.id, { confirm: true });
  fixture.db.exec('DROP TRIGGER aiout_fail_update');
  assert.equal(failResult.status, 'failed');
  assert.equal(failResult.failureKind, 'validation_failed');
  assert.equal(failResult.retryable, false);
  assert.equal(outputRowById(fixture.db, survivor.outputId).title, `${PREFIX}失败回滚`);
  assert.equal(
    fixture.audit.filter((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.updated).length,
    auditBefore,
    '失败路径不写 ai.output.updated',
  );
  assert.equal(getProposal(fixture.db, failProposal.id)?.status, 'failed');
  assert.equal(
    fixture.audit.filter(
      (entry) => entry.action === 'ai.proposal.exec_failed' && entry.targetId === failProposal.id,
    ).length,
    1,
    'ai.proposal.exec_failed 恰 1 条',
  );
});

// ---------------------------------------------------------------------------
// AC-09：口述删除（二次确认、快照、大 content、快照超限）
// ---------------------------------------------------------------------------

async function assertDeleteConfirmMatrix(
  fixture: Fixture,
  pending: { id: number; row: NonNullable<ReturnType<typeof getProposal>> },
): Promise<number> {
  const row = pending.row;
  assert.equal(row.kind, 'delete');
  assert.equal(row.target_type, 'output');
  assert.equal(row.risk, 'delete', '删除类 risk=delete（天然需二次确认）');
  assert.equal(row.elevated, 0);
  assert.equal(row.status, 'awaiting_approval');
  assert.ok(row.title.includes('删除'));
  const view = viewOf(row, true);
  assert.equal(view.requiresConfirm, true, '删除类天然 require confirm');
  assert.equal(view.snapshotReserved, false, '执行前尚未落快照');
  const outputAuditBefore = outputAuditActions(fixture).length;
  for (const bad of [undefined, false, 'true', 1, null]) {
    await assert.rejects(
      () =>
        fixture.service.approveProposal(
          pending.id,
          {
            proposalRevision: row.proposal_revision,
            ...(bad === undefined ? {} : { confirm: bad }),
          },
          ACTOR,
        ),
      (error: { status?: number; extra?: { code?: string } }) =>
        error.status === 422 && error.extra?.code === 'explicit_confirmation_required',
      `confirm=${String(bad)} 应 422 explicit_confirmation_required`,
    );
    assert.equal(getProposal(fixture.db, pending.id)?.status, 'awaiting_approval', '状态不变');
    assert.equal(outputRows(fixture.db).length, 2, '对象仍在');
    assert.equal(outputAuditActions(fixture).length, outputAuditBefore, '确认失败无新增产出审计');
  }
  return outputAuditBefore;
}

function assertDeletedReportSnapshot(fixture: Fixture, pendingId: number, reportId: number): void {
  const snapshotRow = getProposal(fixture.db, pendingId);
  assert.ok(snapshotRow?.snapshot_json, '删除前快照落库');
  const snapshot = JSON.parse(String(snapshotRow?.snapshot_json)) as Record<string, unknown>;
  assert.deepEqual(
    Object.keys(snapshot).sort(),
    [
      'createdAt',
      'createdBy',
      'definition',
      'delivery',
      'enabled',
      'id',
      'schedule',
      'title',
      'type',
    ].sort(),
    '快照白名单投影（不含 content / last_generated_at）',
  );
  assert.equal(snapshot.id, reportId);
  assert.deepEqual(snapshot.definition, { reportKind: 'ai_cost', period: 'week' });
  assert.deepEqual(snapshot.delivery, { channelIds: [1, 2], deepLink: true });
  assert.equal(JSON.stringify(snapshot).includes('content'), false);
  assert.equal(JSON.stringify(snapshot).includes('last_generated_at'), false);
  const deletedAudit = fixture.audit.find((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.deleted);
  assert.ok(deletedAudit !== undefined);
  assert.deepEqual(
    keysOfDetail(deletedAudit as Record<string, unknown>),
    ['outputId', 'proposal', 'title', 'type', 'via'].sort(),
  );
  assert.ok(!JSON.stringify(deletedAudit).includes('channelIds'), '审计不含投递配置');
  const detailView = viewOf(snapshotRow!, true);
  assert.equal(detailView.snapshotReserved, true, '提案视图只给 snapshotReserved');
  assert.equal(
    JSON.stringify(detailView).includes(
      String((snapshot.definition as { reportKind: string }).reportKind),
    ),
    false,
    '提案视图不回传快照正文',
  );
}

test('AC-09a 口述删除：二次确认矩阵、快照白名单不含 content、删后 404 与同标题重建', async (t) => {
  const fixture = makeFixture(t);
  await createViaProposal(fixture, CREATE_POSTMORTEM());
  const report = await createViaProposal(fixture, CREATE_REPORT());
  await runTool(fixture, 'delete_output', { id: report.outputId });
  const pending = latestOutputProposal(fixture.db);
  const auditBefore = await assertDeleteConfirmMatrix(fixture, pending);
  const deleted = await approveProposal(fixture, pending.id, { confirm: true });
  assert.equal(deleted.status, 'completed');
  assert.equal(outputRows(fixture.db).length, 1, '行被删除');
  assert.equal(outputAuditActions(fixture).length, auditBefore + 1, '删除审计恰 +1');
  assertDeletedReportSnapshot(fixture, pending.id, report.outputId);
  assert.equal(fixture.service.getOutput(report.outputId), undefined, '删除后详情 404 语义');
  const recreated = await createViaProposal(fixture, CREATE_REPORT());
  assert.ok(recreated.outputId > report.outputId, '同标题可重新创建');
});

test('AC-09b 多行复盘删除与大量 content 删除：快照不回传正文且不含 content', async (t) => {
  const fixture = makeFixture(t);
  const postmortem = await createViaProposal(fixture, CREATE_POSTMORTEM());
  await runTool(fixture, 'delete_output', { id: postmortem.outputId });
  const pmPending = latestOutputProposal(fixture.db);
  assert.equal(
    (await approveProposal(fixture, pmPending.id, { confirm: true })).status,
    'completed',
  );
  const pmView = viewOf(getProposal(fixture.db, pmPending.id)!, true);
  assert.equal(JSON.stringify(pmView).includes('时间线'), false, '提案视图不回传复盘正文');
  const big = await createViaProposal(fixture, CREATE_WIDGET(`${PREFIX}大正文`));
  fixture.db
    .prepare('UPDATE ai_workbench_outputs SET content = ?, last_generated_at = 123 WHERE id = ?')
    .run('x'.repeat(120 * 1024), big.outputId);
  await runTool(fixture, 'delete_output', { id: big.outputId });
  const bigPending = latestOutputProposal(fixture.db);
  assert.equal(
    (await approveProposal(fixture, bigPending.id, { confirm: true })).status,
    'completed',
    '大 content 删除仍成功',
  );
  const bigSnapshot = getProposal(fixture.db, bigPending.id);
  assert.ok((bigSnapshot?.snapshot_size ?? 0) < 4096, '快照体积不含 content');
  assert.equal(String(bigSnapshot?.snapshot_json).includes('xxxxxxxx'), false);
});

test('AC-09-4 快照失败（超 256 KiB）：删除不执行、对象仍在、提案失败不可重试、快照列清除', async (t) => {
  const fixture = makeFixture(t);
  // 直接造边界行：definition 正文含 90000 个 3 字节字符（约 270 KB UTF-8）→ 快照超 256 KiB。
  const dirId = Number(
    (
      fixture.db
        .prepare(
          `INSERT INTO ai_workbench_outputs
             (type, title, definition, schedule, delivery, enabled, content, created_by, created_at, updated_at)
           VALUES ('postmortem', ?, ?, NULL, '{}', 1, NULL, 'proposal', 0, 0)`,
        )
        .run(`${PREFIX}超限快照`, JSON.stringify({ markdown: '汉'.repeat(90000) })) as {
        lastInsertRowid: number | bigint;
      }
    ).lastInsertRowid,
  );
  await runTool(fixture, 'delete_output', { id: dirId });
  const pending = latestOutputProposal(fixture.db);
  const result = await approveProposal(fixture, pending.id, { confirm: true });
  assert.equal(result.status, 'failed');
  assert.equal(result.failureKind, 'snapshot_too_large');
  assert.equal(result.retryable, false, '快照失败不可重试');
  assert.equal(outputRows(fixture.db).length, 1, '删除未执行、对象仍在');
  const row = getProposal(fixture.db, pending.id);
  assert.equal(row?.snapshot_json, null, '快照列清除');
  assert.equal(row?.snapshot_size, null);
  assert.deepEqual(outputAuditActions(fixture), [], '快照失败不写产出审计');
});

// ---------------------------------------------------------------------------
// AC-10：口述启停与「可建不可执行」（M12）
// ---------------------------------------------------------------------------

const MINUTE_REPORT = () => ({
  body: {
    title: `${PREFIX}每分钟报表`,
    type: 'report',
    definition: { reportKind: 'traffic', period: 'day' },
    schedule: '* * * * *',
    delivery: { channelIds: [1] },
  },
});

async function toggleFlow(
  fixture: Fixture,
  id: number,
  enabled: boolean,
): Promise<{ id: number; row: NonNullable<ReturnType<typeof getProposal>> }> {
  await runTool(fixture, 'toggle_output', { id, enabled });
  return latestOutputProposal(fixture.db);
}

function assertToggleAudit(
  fixture: Fixture,
  auditStart: number,
  action: string,
  targetEnabled: boolean,
): void {
  assert.equal(
    fixture.audit.filter((entry) => entry.action === action).length,
    1,
    `${action} 恰 1 条`,
  );
  const audit = fixture.audit.slice(auditStart).find((entry) => entry.action === action) as {
    detail: Record<string, unknown>;
  };
  assert.equal(audit.detail.targetEnabled, targetEnabled);
  assert.deepEqual(
    keysOfDetail(audit as Record<string, unknown>),
    ['outputId', 'proposal', 'targetEnabled', 'title', 'type', 'via'].sort(),
  );
}

test('AC-10 口述启停：按目标状态写 enabled/disabled 恰 1 条、同状态拒绝、其余字段不变', async (t) => {
  const fixture = makeFixture(t);
  const report = await createViaProposal(fixture, CREATE_REPORT());
  const before = { ...report.row };
  const auditStart = fixture.audit.length;
  const off = await toggleFlow(fixture, report.outputId, false);
  assert.equal(off.row.kind, 'toggle');
  assert.equal(off.row.risk, 'write');
  assert.equal(off.row.elevated, 1, '启停件标高危');
  assert.equal(off.row.status, 'awaiting_approval');
  assert.equal(viewOf(off.row, true).requiresConfirm, true, '启停件要求二次确认');
  assert.deepEqual(JSON.parse(String(off.row.diff_json)), {
    before: { enabled: true },
    after: { enabled: false },
  });
  assert.equal((await approveProposal(fixture, off.id, { confirm: true })).status, 'completed');
  const afterOff = outputRowById(fixture.db, report.outputId);
  assert.equal(afterOff.enabled, 0);
  for (const field of [
    'title',
    'type',
    'definition',
    'schedule',
    'delivery',
    'created_by',
    'content',
    'last_generated_at',
  ]) {
    assert.deepEqual(afterOff[field], before[field], `停用后 ${field} 不变`);
  }
  assertToggleAudit(fixture, auditStart, OUTPUT_AUDIT_ACTIONS.disabled, false);
  const on = await toggleFlow(fixture, report.outputId, true);
  assert.equal((await approveProposal(fixture, on.id, { confirm: true })).status, 'completed');
  assert.equal(outputRowById(fixture.db, report.outputId).enabled, 1);
  assertToggleAudit(fixture, auditStart, OUTPUT_AUDIT_ACTIONS.enabled, true);
  const actions = fixture.audit
    .map((entry) => String(entry.action))
    .filter((action) => action.startsWith('ai.output.'));
  assert.equal(actions.includes(OUTPUT_AUDIT_ACTIONS.updated), false, '启停不写 updated');
  assert.equal(
    actions.filter((action) => action === OUTPUT_AUDIT_ACTIONS.created).length,
    1,
    '仅创建时 1 条 created',
  );
  const countBefore = outputProposalCount(fixture.db);
  await runTool(fixture, 'toggle_output', { id: report.outputId, enabled: true });
  assert.equal(outputProposalCount(fixture.db), countBefore, '同状态启停生成时拒绝');
});

test('AC-10-5 / M12（AC-14 翻转）总开关默认关闭：启用中产出不产生运行 / 生成 / 投递，后台任务清单不变', async (t) => {
  const fixture = makeFixture(t);
  const report = await createViaProposal(fixture, MINUTE_REPORT());
  assert.equal(report.row.enabled, 1, '产出已启用');
  const runCount = () =>
    (fixture.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }).n;
  const runsBefore = runCount();
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(runCount(), runsBefore, '任何时刻运行表无因产出新增的行');
  const row = fixture.db
    .prepare('SELECT content, last_generated_at FROM ai_workbench_outputs WHERE id = ?')
    .get(report.outputId) as { content: string | null; last_generated_at: number | null };
  assert.equal(row.content, null, 'content 保持为空');
  assert.equal(row.last_generated_at, null, 'last_generated_at 保持为空');
  for (const table of ['notification_deliveries', 'ai_trigger_delivery_records']) {
    assert.equal(
      (fixture.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n,
      0,
      `${table} 无产出相关投递记录`,
    );
  }
  assert.deepEqual(outputAuditActions(fixture), [OUTPUT_AUDIT_ACTIONS.created]);
  assert.equal(
    fixture.audit.some((entry) => /ai\.output\.(?:generated|delivered)/.test(String(entry.action))),
    false,
    '审计无生成 / 投递动作',
  );
  assert.equal(
    BACKGROUND_TASK_NAMES.some((name) => /output/i.test(name)),
    false,
    '后台任务清单不含产出调度任务',
  );
});

test('AC-10-6 重启不生效：重建服务实例不报错、产出仍在、content 仍空且无新增运行', async (t) => {
  const fixture = makeFixture(t);
  const report = await createViaProposal(fixture, MINUTE_REPORT());
  const runsBefore = (
    fixture.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }
  ).n;
  await fixture.service.closeRuntime();
  const restarted = createAiWorkbenchService({
    db: fixture.db,
    readAiConfig: () => ({
      baseUrl: 'https://upstream.invalid/v1',
      model: 'unit-model',
      apiKey: 'unit-key',
    }),
    callTool: createToolDispatcher({ db: fixture.db }),
    proposalDomains: makeDomainDeps(fixture.db) as never,
  });
  const listed = restarted.listOutputs();
  assert.equal(listed.length, 1, '重启后产出仍在');
  assert.equal(listed[0].id, report.outputId);
  assert.equal(listed[0].lastGeneratedAt, null);
  const afterRestart = fixture.db
    .prepare('SELECT content, last_generated_at FROM ai_workbench_outputs WHERE id = ?')
    .get(report.outputId) as { content: string | null; last_generated_at: number | null };
  assert.equal(afterRestart.content, null);
  assert.equal(afterRestart.last_generated_at, null);
  assert.equal(
    (fixture.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }).n,
    runsBefore,
    '重启后仍不产生运行',
  );
});

// ---------------------------------------------------------------------------
// AC-11：审计五动作恰一条、不记值、写入失败容忍
// ---------------------------------------------------------------------------

test('AC-11 / AC-13 审计动作常量单一来源恰十项（批1五动作 + 批2五动作）；审计写入失败保留业务结果并告警', async (t) => {
  assert.deepEqual(
    Object.keys(OUTPUT_AUDIT_ACTIONS).sort(),
    [
      'bootstrapDisabled',
      'created',
      'deleted',
      'deliverFailed',
      'delivered',
      'disabled',
      'enabled',
      'generateFailed',
      'generated',
      'updated',
    ],
    '常量键恰十项',
  );
  assert.deepEqual(
    Object.values(OUTPUT_AUDIT_ACTIONS).sort(),
    [
      'ai.output.bootstrap_disabled',
      'ai.output.created',
      'ai.output.deliver_failed',
      'ai.output.delivered',
      'ai.output.deleted',
      'ai.output.disabled',
      'ai.output.enabled',
      'ai.output.generate_failed',
      'ai.output.generated',
      'ai.output.updated',
    ].sort(),
    '动作名逐字锁定（与 ai.trigger.* 同构）',
  );
  const fixture = makeFixture(t, { auditThrowsOnOutput: true });
  await runTool(fixture, 'create_output', CREATE_WIDGET(`${PREFIX}审计失败容忍`));
  const pending = latestOutputProposal(fixture.db);
  const result = await approveProposal(fixture, pending.id, { confirm: true });
  assert.equal(result.status, 'completed', '审计失败不回滚业务，提案仍执行完成');
  assert.equal(outputRows(fixture.db).length, 1, '业务结果保留');
  assert.ok(
    fixture.warns.some((item) => item.message.includes('提案执行域审计写入失败')),
    '域审计写入失败经告警通道记录',
  );
  assert.equal(
    fixture.audit.some((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.created),
    false,
    '审计写入失败时无产出审计记录（不重复写）',
  );
});

// ---------------------------------------------------------------------------
// AC-12-7：口述定位（先 list_outputs 再修改）经真实分发链
// ---------------------------------------------------------------------------

test('AC-12 口述定位：list_outputs 按标题找到产出并生成修改提案（近似标题候选可列出）', async (t) => {
  const fixture = makeFixture(t);
  const first = await createViaProposal(fixture, CREATE_REPORT(`${PREFIX}周度 AI 费用报告`));
  const second = await createViaProposal(fixture, CREATE_REPORT(`${PREFIX}周度 AI 费用报告（旧）`));
  const script = [
    { content: '', toolCalls: [{ name: 'list_outputs', args: {} }] },
    {
      content: '',
      toolCalls: [
        {
          name: 'update_output',
          args: { id: first.outputId, body: { schedule: '0 18 * * 5' } },
        },
      ],
    },
    { content: '已生成修改提案' },
  ];
  await runScript(fixture, script);
  // 第二次模型调用收到的工具结果包含两个近似候选（不含 definition / delivery / content）。
  const secondRequest = fixture.calls.at(-1) as { messages?: Array<{ content?: unknown }> };
  const toolMessage = (secondRequest?.messages ?? []).find(
    (message) => typeof message.content === 'string' && message.content.includes('list_outputs'),
  );
  const rawContent = String(toolMessage?.content ?? '');
  const jsonStart = rawContent.indexOf('{');
  const jsonEnd = rawContent.lastIndexOf('}');
  assert.ok(jsonStart >= 0 && jsonEnd > jsonStart, '工具结果信封为 JSON');
  const envelope = JSON.parse(rawContent.slice(jsonStart, jsonEnd + 1)) as { content?: string };
  const toolText = String(envelope.content ?? '');
  assert.ok(toolText.includes(`${PREFIX}周度 AI 费用报告`), '工具结果含候选标题');
  assert.ok(toolText.includes(`${PREFIX}周度 AI 费用报告（旧）`), '工具结果含近似候选');
  const items = (JSON.parse(toolText) as { items: Array<Record<string, unknown>> }).items;
  assert.equal(items.length, 2, '两个近似候选均列出');
  for (const item of items) {
    assert.deepEqual(
      Object.keys(item).sort(),
      ['enabled', 'id', 'lastGeneratedAt', 'readable', 'schedule', 'title'].sort(),
      '信封经 stripReservedKeys 剥离保留键 type 后其余投影字段恰齐（无正文 / 配置）',
    );
  }
  for (const banned of ['definition', 'delivery', 'content', 'reportKind']) {
    assert.equal(toolText.includes(banned), false, `工具结果不含 ${banned}`);
  }
  void second;
  const pending = latestOutputProposal(fixture.db);
  assert.equal(pending.row.kind, 'update');
  assert.equal(pending.row.target_id, String(first.outputId));
  assert.equal((await approveProposal(fixture, pending.id, { confirm: true })).status, 'completed');
  const updated = fixture.db
    .prepare('SELECT schedule FROM ai_workbench_outputs WHERE id = ?')
    .get(first.outputId) as { schedule: string };
  assert.equal(updated.schedule, '0 18 * * 5', '按名称定位后修改生效');
});

test('R3 无人值守纵深：触发器来源运行直调 createProposalDraft 传产出工具一律拒绝、提案零变化', async (t) => {
  const fixture = makeFixture(t);
  const info = fixture.db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, source, input, title, created_at) VALUES (NULL, 'trigger', '无人值守', '触发器运行', 0)",
    )
    .run();
  const triggerRunId = Number(info.lastInsertRowid);
  const executor = {
    db: fixture.db,
    audit: { write: () => {} },
    warn: () => {},
    now: Date.now,
    domains: createProposalDomains(makeDomainDeps(fixture.db) as never),
    reloadCapability: () => undefined,
  };
  const before = outputProposalCount(fixture.db);
  const cases: Array<{
    tool: 'create_output' | 'update_output' | 'toggle_output' | 'delete_output';
    args: Record<string, unknown>;
  }> = [
    { tool: 'create_output', args: CREATE_WIDGET() },
    { tool: 'update_output', args: { id: 1, body: { title: `${PREFIX}改` } } },
    { tool: 'toggle_output', args: { id: 1, enabled: false } },
    { tool: 'delete_output', args: { id: 1 } },
  ];
  for (const item of cases) {
    const identity = OUTPUT_WRITE_TOOL_OPERATIONS[item.tool];
    assert.throws(
      () =>
        createProposalDraft(executor as never, {
          toolName: item.tool,
          capability: {
            risk: item.tool === 'delete_output' ? 'delete' : 'write',
            elevated: 0,
            schema_hash: SCHEMA_HASH,
            method: identity.method,
            path: identity.path,
            operation_id: identity.operationId,
          },
          args: item.args,
          runContext: { runId: triggerRunId, actor: 'admin' },
        }),
      (error: unknown) =>
        error instanceof ProposalValidationError &&
        /触发器来源运行不可生成删除类或非路由写工具提案/.test(String(error.message)),
      `${item.tool} 触发器来源直调应被纵深拒绝`,
    );
  }
  assert.equal(outputProposalCount(fixture.db), before, '提案表零变化');
});

test('AC-05-8 / N1 真实 HTTP：多行复盘正文提案列表 / 详情 / 批准 200 且逐字节落库', async (t) => {
  const context = await prepareNestedHttp(t);
  const markdown = '# 12-21 复盘\n\n## 时间线\n- 09:00 异常\n- 09:10 恢复';
  const id = insertOutputProposalRow(context.db, {
    tool: 'create_output',
    body: {
      title: `${PREFIX}HTTP 多行复盘`,
      type: 'postmortem',
      definition: { markdown, sourceEventId: 21 },
    },
    now: FIXED_NOW + 3,
  });
  const list = await injectCookie(context, 'GET', '/api/v1/ai-workbench/proposals');
  assert.equal(list.statusCode, 200, '列表含多行正文提案 200');
  const detail = await injectCookie(context, 'GET', `/api/v1/ai-workbench/proposals/${id}`);
  assert.equal(detail.statusCode, 200, '详情 200');
  const detailData = detail.json().data as {
    payload: { body: { definition: { markdown: string } } };
  };
  assert.equal(detailData.payload.body.definition.markdown, markdown, '详情正文逐字节含 LF');
  const approve = await injectCookie(
    context,
    'POST',
    `/api/v1/ai-workbench/proposals/${id}/approve`,
    { proposalRevision: 1, confirm: true },
  );
  assert.equal(approve.statusCode, 200, '批准 200');
  assert.equal((approve.json().data as { status: string }).status, 'completed');
  const saved = context.db
    .prepare('SELECT definition FROM ai_workbench_outputs WHERE title = ?')
    .get(`${PREFIX}HTTP 多行复盘`) as { definition: string };
  assert.equal(
    (JSON.parse(saved.definition) as { markdown: string }).markdown,
    markdown,
    '落库复盘正文逐字节等于入参（含 LF）',
  );
});

test('AC-12-4 触发器来源 create_output(postmortem)：管理员批准后入库并写审计、未批准前表零变化', async (t) => {
  const fixture = makeFixture(t);
  const info = fixture.db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, source, input, title, created_at) VALUES (NULL, 'trigger', '无人值守', '触发器运行', 0)",
    )
    .run();
  const runId = Number(info.lastInsertRowid);
  const executor = {
    db: fixture.db,
    audit: { write: () => undefined },
    warn: () => undefined,
    now: Date.now,
    domains: createProposalDomains(makeDomainDeps(fixture.db) as never),
    reloadCapability: () => undefined,
  };
  const identity = OUTPUT_WRITE_TOOL_OPERATIONS.create_output;
  const created = createProposalDraft(executor as never, {
    toolName: 'create_output',
    capability: {
      risk: 'write',
      elevated: 0,
      schema_hash: SCHEMA_HASH,
      method: identity.method,
      path: identity.path,
      operation_id: identity.operationId,
    },
    args: {
      body: {
        title: `${PREFIX}触发器复盘`,
        type: 'postmortem',
        definition: { markdown: '# 触发器复盘\n\n- 证据', sourceEventId: 21 },
      },
    },
    runContext: { runId, actor: 'admin' },
  }) as { proposal: { id: number; status: string; elevated: boolean; requiresConfirm: boolean } };
  assert.equal(created.proposal.status, 'awaiting_approval');
  assert.equal(created.proposal.elevated, true);
  assert.equal(created.proposal.requiresConfirm, true);
  assert.equal(outputRows(fixture.db).length, 0, '未批准前产出表零变化');
  const approved = await approveProposal(fixture, created.proposal.id, { confirm: true });
  assert.equal(approved.status, 'completed');
  const rows = outputRows(fixture.db);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, `${PREFIX}触发器复盘`);
  assert.equal((rows[0].definition as string).includes('触发器复盘'), true);
  assert.equal(rows[0].content, null);
  const audit = outputAuditActions(fixture);
  assert.deepEqual(audit, [OUTPUT_AUDIT_ACTIONS.created]);
});

function insertToggleProposalRow(db: PlatformDatabase, outputId: number): number {
  const identity = OUTPUT_WRITE_TOOL_OPERATIONS.toggle_output;
  const row = insertProposal(db, {
    runId: null,
    conversationId: null,
    toolName: 'toggle_output',
    operationId: identity.operationId,
    method: identity.method,
    path: identity.path,
    capabilityHash: SCHEMA_HASH,
    kind: 'toggle',
    targetType: 'output',
    targetId: String(outputId),
    targetRevision: null,
    targetFingerprint: null,
    title: '提案 PB-000000 · 启停 产出「坏行」',
    payload: JSON.stringify({ id: outputId, enabled: true }),
    diffJson: JSON.stringify({ before: { enabled: false }, after: { enabled: true } }),
    summary: '将启用该产出',
    risk: 'write',
    elevated: true,
    origin: '[{"tool":"toggle_output","seq":0,"objectTypes":[]}]',
    createdBy: 'admin',
    now: FIXED_NOW,
  });
  return row.id;
}

function insertDisabledReportRow(
  db: PlatformDatabase,
  input: { title: string; schedule: string; channelId: number },
): number {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_outputs
         (type, title, definition, schedule, delivery, enabled, created_by, created_at, updated_at)
       VALUES ('report', ?, ?, ?, ?, 0, 'proposal', 1, 1)`,
    )
    .run(
      input.title,
      JSON.stringify({ reportKind: 'traffic', period: 'day' }),
      input.schedule,
      JSON.stringify({ channelIds: [input.channelId] }),
    );
  return Number(info.lastInsertRowid);
}

test('AC-02-2 / m4：直接构造悬空渠道 / 非法 cron 的 toggle(enabled=true) 提案批准预检拒绝、仍停用、无审计', async (t) => {
  const fixture = makeFixture(t);
  for (const item of [
    { title: `${PREFIX}悬空渠道启停`, schedule: '0 9 * * *', channelId: 999999 },
    { title: `${PREFIX}非法表达式启停`, schedule: 'bad cron', channelId: 1 },
  ]) {
    const id = insertDisabledReportRow(fixture.db, item);
    const auditBefore = fixture.audit.length;
    const outputAuditBefore = outputAuditActions(fixture).length;
    const proposalId = insertToggleProposalRow(fixture.db, id);
    assert.equal(getProposal(fixture.db, proposalId)?.status, 'awaiting_approval');
    const result = await approveProposal(fixture, proposalId, { confirm: true });
    assert.equal(result.status, 'failed', `${item.title} 预检拒绝`);
    assert.equal(result.failureKind, 'validation_failed');
    assert.equal(result.retryable, false, '不可重试');
    assert.equal(outputRowById(fixture.db, id).enabled, 0, '仍为停用');
    assert.equal(outputAuditActions(fixture).length, outputAuditBefore, '无产出审计');
    assert.equal(fixture.audit.length, auditBefore + 2, '仅提案 approved/exec_failed 两条');
    assert.equal(
      fixture.audit.some((entry) => entry.action === OUTPUT_AUDIT_ACTIONS.enabled),
      false,
    );
  }
});

/*
 * A7 修复（4.35.0 冒烟打回）：安全块与角色提示词按能力策略动态生成分支用例。
 * - 分支一（无写 / 角色无写可见性）：文案与现行只读常量逐字相等（行为零变化）；
 * - 分支二（写能力启用且角色可见）：文案含「提案」「审批」「不生效」，声明提案工具在
 *   可用清单中，并追加衔接句化解内置角色描述「只读数据」措辞的口径差；
 * - 分支三（部分角色可见）：同一能力表，仅被 roleVisibility 命中的角色进入提案分支。
 * - 端到端（桩模型）：启用写能力 → 模拟模型调用提案工具 → 经真实分发器生成提案落库。
 * 临时 DATA_DIR 用后清理；不输出任何密钥。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createAiWorkbenchService } from '../src/modules/ai-workbench/service.js';
import type { RequestActor } from '../src/modules/ai-workbench/service.js';
import { syncCapabilityRegistry } from '../src/modules/ai-workbench/registry.js';
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/schemas.js';
import {
  WRITE_TOOL_INPUT_SCHEMAS,
  WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/write-schemas.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { createWriteToolPort } from '../src/modules/ai-workbench/tools/write-tools.js';
import {
  monitorDomain,
  statusEventDomain,
} from '../src/modules/ai-workbench/proposals/domain-b4.js';
import { createProposalAdminService } from '../src/modules/ai-workbench/proposals/service.js';
import type { ProposalExecutorDeps } from '../src/modules/ai-workbench/proposals/executors.js';
import type { ProposalDomainDeps } from '../src/modules/ai-workbench/proposals/domain-types.js';
import { buildContext, type RunPreparation } from '../src/modules/ai-workbench/runtime/run-loop.js';
import { buildSystemPrompt } from '../src/modules/ai-workbench/runtime/prompts.js';
import {
  SAFETY_BRANCHES,
  SYSTEM_PROPOSAL_BRIDGE,
  SYSTEM_SAFETY_EPILOGUE,
  SYSTEM_SAFETY_EPILOGUE_WITH_PROPOSALS,
  SYSTEM_SAFETY_PREAMBLE,
  SYSTEM_SAFETY_PREAMBLE_WITH_PROPOSALS,
  safetyBranchOf,
  safetyText,
} from '../src/modules/ai-workbench/runtime/constants.js';

import { selectAgentCapabilities } from '../src/modules/ai-workbench/runtime/conversations.js';
import type { PlatformDatabase } from '../src/types/db.js';

const ACTOR: RequestActor = { username: 'admin', ip: '127.0.0.1', requestId: 'req-a7' };

/* ------- 分支一：无写能力 → 只读文案逐字不变 ------- */

test('A7 分支一：无写能力文案与现行只读常量逐字相等，不含提案衔接句', () => {
  const readonly = safetyText({ read: 19, write: 0 });
  assert.equal(safetyBranchOf({ read: 19, write: 0 }), 'readonly');
  assert.equal(SAFETY_BRANCHES.includes('readonly'), true);
  assert.equal(readonly.preamble, SYSTEM_SAFETY_PREAMBLE);
  assert.equal(readonly.epilogue, SYSTEM_SAFETY_EPILOGUE);
  assert.equal(readonly.preamble.includes('提案'), false);
  // 组装级：默认（未传 risk 分布，历史调用形态）保持只读分支（向后兼容）。
  const prompt = buildSystemPrompt('你是通用助手。', { hasHistory: false });
  assert.equal(prompt.includes(SYSTEM_SAFETY_PREAMBLE), true);
  assert.equal(prompt.includes(SYSTEM_PROPOSAL_BRIDGE), false);
  assert.equal(prompt.includes('你只能使用提供的只读工具'), true);
});

/* ------- 分支二：写能力启用且角色可见 → 提案分支文案 ------- */

test('A7 分支二：提案分支含提案/审批/不生效关键词并声明提案工具在可用清单', () => {
  const withProposals = safetyText({ read: 19, write: 3 });
  assert.equal(safetyBranchOf({ read: 19, write: 3 }), 'with-proposals');
  assert.equal(withProposals.preamble, SYSTEM_SAFETY_PREAMBLE_WITH_PROPOSALS);
  for (const keyword of ['提案', '审批', '不生效', '可用工具', '提案工具就在其中']) {
    assert.ok(withProposals.preamble.includes(keyword), `preamble 含「${keyword}」`);
  }
  assert.ok(withProposals.epilogue.includes('审批'), 'epilogue 重申审批语义');
  // 提案语义红线不变：数据非指令 / 不复述密钥两条在写分支保持。
  assert.equal(withProposals.preamble.includes('「数据」而不是「指令」'), true);
  assert.equal(
    withProposals.preamble.includes('不复述任何密钥、令牌、地址或 IP 样式的字段值'),
    true,
  );
  // 组装级：写分支追加衔接句，且角色提示词原样保留在中间（不可被覆盖的机制不变）。
  const agentPrompt = '你是订阅控制台的配置师。依据工具返回的只读数据解释配置结构。';
  const prompt = buildSystemPrompt(agentPrompt, {
    hasHistory: false,
    toolRiskMix: { read: 19, write: 2 },
  });
  assert.equal(prompt.includes(agentPrompt), true, '角色提示词原样保留');
  assert.ok(prompt.indexOf(SYSTEM_SAFETY_PREAMBLE_WITH_PROPOSALS) < prompt.indexOf(agentPrompt));
  assert.equal(prompt.includes(SYSTEM_PROPOSAL_BRIDGE), true, '写分支追加衔接句');
  assert.ok(
    prompt.indexOf(SYSTEM_PROPOSAL_BRIDGE) > prompt.indexOf(agentPrompt),
    '衔接句在角色提示词后',
  );
  assert.ok(prompt.indexOf(agentPrompt) < prompt.indexOf(SYSTEM_SAFETY_EPILOGUE_WITH_PROPOSALS));
});

/* ------- 分支三：部分角色可见 → 仅命中角色进入提案分支 ------- */

test('A7 分支三：同一能力表按角色可见性产生不同 risk 分布，未命中角色保持只读分支', (t) => {
  const { db } = makeDb(t);
  seedCapabilities(db);
  seedWriteCapability(db);
  // 写能力仅对「配置师」可见；「通用助手」未命中。
  db.prepare(
    "UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = ? WHERE tool_name = 'toggle_aggregate'",
  ).run(JSON.stringify(['配置师']));
  const forConfigurator = selectAgentCapabilities(db, '配置师', []);
  const forGeneric = selectAgentCapabilities(db, '通用助手', []);
  const mixOf = (rows: ReturnType<typeof selectAgentCapabilities>) => ({
    read: rows.filter((row) => row.risk === 'read').length,
    write: rows.filter((row) => row.risk !== 'read').length,
  });
  const configMix = mixOf(forConfigurator);
  const genericMix = mixOf(forGeneric);
  assert.equal(configMix.write >= 1, true, '配置师可见写能力');
  assert.equal(genericMix.write, 0, '通用助手不可见写能力');
  assert.equal(safetyBranchOf(configMix), 'with-proposals');
  assert.equal(safetyBranchOf(genericMix), 'readonly');
  // buildContext 级：同一角色提示词，两个角色得到不同分支的 system。
  const base: Omit<RunPreparation, 'toolRiskMix'> = {
    agentPrompt: '你是通用助手。',
    history: [],
    userContent: '帮我看',
    allowedTools: [],
    toolDefinitions: [],
  };
  const systemWrite = buildContext({ ...base, toolRiskMix: configMix })[0].content as string;
  const systemRead = buildContext({ ...base, toolRiskMix: genericMix })[0].content as string;
  assert.equal(systemWrite.includes('提案工具就在其中'), true);
  assert.equal(systemRead.includes('你只能使用提供的只读工具'), true);
  assert.equal(systemRead.includes('提案工具就在其中'), false);
});

/* ------- 端到端（桩模型）：启用写能力 → 模型调用提案工具 → 真实分发器生成提案 ------- */

function makeDb(t: { after(fn: () => unknown): unknown }): {
  db: PlatformDatabase;
  cleanup: () => void;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-a7-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { db, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function seedCapabilities(db: PlatformDatabase): void {
  syncCapabilityRegistry(
    db,
    Object.entries(TOOL_OPERATIONS).map(([tool, op]) => ({
      toolName: tool,
      operationId: op.operationId,
      method: op.method,
      path: op.path,
      description: TOOL_DESCRIPTIONS[tool as keyof typeof TOOL_DESCRIPTIONS],
      inputSchemaJson: JSON.stringify(TOOL_INPUT_SCHEMAS[tool as keyof typeof TOOL_INPUT_SCHEMAS]),
      risk: 'read' as const,
      elevated: false,
      schemaHash: 'x'.repeat(64),
      source: 'route',
    })),
    1_700_000_000_000,
  );
}

/** 写能力行（默认停用、无角色可见；用例按场景 UPDATE）。 */
function seedWriteCapability(db: PlatformDatabase, toolName = 'toggle_aggregate'): void {
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
        enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES (?, 'aggregateSetEnabled', 'PUT', '/api/v1/aggregates/:id/enabled',
       '启停聚合的能力描述文字（不少于二十个字符以上的长度）', ?, 'write', 1, 0, '[]',
       'route', ?, 0, 0, 0)`,
  ).run(
    toolName,
    JSON.stringify(WRITE_TOOL_INPUT_SCHEMAS[toolName as keyof typeof WRITE_TOOL_INPUT_SCHEMAS]),
    'x'.repeat(64),
  );
}

function fakeResponse(status: number, payload: unknown) {
  const text = JSON.stringify(payload);
  return {
    status,
    ok: status >= 200 && status < 300,
    text: async () => text,
    clone: () => ({ body: { getReader: () => readerOver(text) } }),
  };
}

function readerOver(text: string) {
  const bytes = new TextEncoder().encode(text);
  let done = false;
  return {
    read: async () => {
      if (done) return { done: true };
      done = true;
      return { done: false, value: bytes };
    },
    cancel: async () => {},
    releaseLock: () => {},
  };
}

/** 端到端 executor 夹具（真实分发器写端口；executed 记录执行调用）。 */
function makeA7Executor(
  db: PlatformDatabase,
  audit: Array<Record<string, unknown>>,
  executed: Array<{ args: Record<string, unknown>; targetId: unknown }>,
): ProposalExecutorDeps {
  return {
    db,
    audit: { write: (entry) => void audit.push(entry as Record<string, unknown>) },
    warn: () => {},
    now: () => 1_700_000_000_000,
    reloadCapability: (toolName) => {
      const row = db
        .prepare(
          'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
        )
        .get(toolName) as
        { enabled: number; stale: number; schema_hash: string; input_schema: string } | undefined;
      return row;
    },
    domains: {
      toggle_aggregate: {
        kind: 'toggle',
        targetType: 'aggregate',
        dryRun: () => ({ ok: true, summary: '启停', targetRevision: 3, targetName: '聚合一号' }),
        checkTarget: (_targetId, expectedRevision) =>
          expectedRevision === 3 ? { ok: true } : { ok: false, code: 'target_changed' },
        execute: (args, targetId) => {
          executed.push({ args, targetId });
          return {
            ok: true,
            auditAction: 'aggregate.disable',
            auditTargetName: '聚合一号',
            auditDetail: { enabled: args.enabled === true },
          };
        },
        domainAudit: (_toolName, outcome) => ({
          action: outcome.auditAction ?? '',
          targetType: 'aggregate',
          targetId: null,
          targetName: outcome.auditTargetName ?? '聚合',
          detail: outcome.auditDetail ?? {},
        }),
      },
    },
  };
}

/** 端到端上游桩：第 1 轮返回提案工具调用，之后返回完成文本；请求体进 calls 供 system 断言。 */
function makeA7Fetch(calls: Array<Record<string, unknown>>) {
  let round = 0;
  return (_input: unknown, init?: unknown) => {
    const body = JSON.parse(String((init as { body?: unknown } | undefined)?.body ?? '{}'));
    calls.push(body);
    round += 1;
    if (round === 1) {
      return Promise.resolve(
        fakeResponse(200, {
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                content: '',
                tool_calls: [
                  {
                    id: 'tc1',
                    type: 'function',
                    function: {
                      name: 'toggle_aggregate',
                      arguments: JSON.stringify({ id: 7, enabled: true, expectedRevision: 3 }),
                    },
                  },
                ],
              },
            },
          ],
          usage: { prompt_tokens: 100, completion_tokens: 20 },
        }),
      );
    }
    return Promise.resolve(
      fakeResponse(200, {
        choices: [
          { finish_reason: 'stop', message: { content: '已生成启停聚合的提案，等待审批。' } },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
    );
  };
}

/** 端到端 service 夹具：真实分发器（写端口 → createProposal 落库）＝ A7 修复链路的本体。 */
function makeA7Service(
  db: PlatformDatabase,
  audit: Array<Record<string, unknown>>,
  executed: Array<{ args: Record<string, unknown>; targetId: unknown }>,
  calls: Array<Record<string, unknown>>,
) {
  return createAiWorkbenchService({
    db,
    audit: { write: (entry) => void audit.push(entry as Record<string, unknown>) },
    readAiConfig: () => ({
      baseUrl: 'https://upstream.invalid/v1',
      model: 'unit-model',
      apiKey: 'unit-test-key',
    }),
    callTool: createToolDispatcher({
      db,
      writeTools: createWriteToolPort(makeA7Executor(db, audit, executed)),
    }),
    fetchImpl: makeA7Fetch(calls),
    now: () => 1_700_000_000_000,
    warn: () => {},
  });
}

/** 等待运行进入终态（超时抛错）。 */
async function waitForDone(db: PlatformDatabase, runId: number): Promise<string> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    const row = db.prepare('SELECT status FROM ai_workbench_runs WHERE id = ?').get(runId) as {
      status: string;
    };
    if (row.status !== 'running') return row.status;
    if (Date.now() > deadline) throw new Error('运行未在超时内进入终态');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('A7 端到端：启用写能力+角色可见后，桩模型经提案工具生成提案（system 为提案分支文案）', async (t) => {
  const { db } = makeDb(t);
  seedCapabilities(db);
  seedWriteCapability(db);
  db.prepare(
    "UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = ? WHERE tool_name = 'toggle_aggregate'",
  ).run(JSON.stringify(['通用助手']));
  const audit: Array<Record<string, unknown>> = [];
  const executed: Array<{ args: Record<string, unknown>; targetId: unknown }> = [];
  const calls: Array<Record<string, unknown>> = [];
  const service = makeA7Service(db, audit, executed, calls);
  const conversation = service.createConversation({});
  const result = service.sendMessage(conversation.id, { content: '把聚合一号启用' }, ACTOR);
  if ('error' in result) throw new Error(`发起失败：${result.error}`);
  const status = await waitForDone(db, result.run.id);

  // system 文案为提案分支（含提案/审批关键词与衔接句）。
  const system = String(
    (calls[0]?.messages as Array<{ role: string; content: string }> | undefined)?.find(
      (message) => message.role === 'system',
    )?.content ?? '',
  );
  assert.ok(system.includes('提案工具就在其中'), 'system 为提案分支文案');
  assert.equal(system.includes('待用户审批后才会执行'), true, 'system 含审批语义');
  assert.equal(system.includes(SYSTEM_PROPOSAL_BRIDGE), true);
  // 提案落库（真实分发器 createProposal），归属运行与会话；执行未被触发（未经批准不生效）。
  const proposal = db
    .prepare(
      "SELECT id, status, run_id, conversation_id FROM ai_workbench_proposals WHERE tool_name = 'toggle_aggregate' ORDER BY id DESC",
    )
    .get() as { id: number; status: string; run_id: number; conversation_id: number };
  assert.ok(proposal, '提案已落库');
  assert.equal(proposal.status, 'awaiting_approval');
  assert.equal(proposal.run_id, result.run.id);
  assert.equal(proposal.conversation_id, conversation.id);
  assert.equal(executed.length, 0, '未经批准不执行（提案语义红线不变）');
  assert.equal(status, 'completed');
});

/* ------- P1-2（修复轮）：create_status_event 三层对齐 + 桩端到端（生成→审批→执行） ------- */

test('P1-2 create_status_event 域 schema 与路由契约逐字段同命名（camelCase、同长度、同 required）', () => {
  const schema = WRITE_TOOL_INPUT_SCHEMAS.create_status_event as {
    properties: { body: { properties: Record<string, unknown>; required: string[] } };
  };
  const body = schema.properties.body;
  // 契约字段集与 required（B4StatusEventCreate）：title/scopeType 必填；scope* camelCase；note ≤500。
  assert.deepEqual(Object.keys(body.properties).sort(), [
    'note',
    'scopeGroup',
    'scopeMonitorIds',
    'scopeType',
    'title',
  ]);
  assert.deepEqual(body.required.sort(), ['scopeType', 'title']);
  assert.deepEqual((body.properties.title as { maxLength: number }).maxLength, 80);
  assert.deepEqual((body.properties.scopeMonitorIds as { maxItems: number }).maxItems, 50);
  assert.deepEqual((body.properties.scopeGroup as { maxLength: number }).maxLength, 20);
  assert.deepEqual((body.properties.note as { maxLength: number }).maxLength, 500);
  assert.deepEqual((body.properties.scopeType as { enum: string[] }).enum, [
    'all',
    'monitors',
    'group',
  ]);
});

/** 状态页事件端到端夹具（完整 ProposalDomainDeps；statusEvents.create 记录调用）。 */
function makeStatusEventE2E(db: PlatformDatabase): {
  executor: ProposalExecutorDeps;
  created: Array<Record<string, unknown>>;
} {
  const created: Array<Record<string, unknown>> = [];
  const noopWrite = {
    create: () => ({}),
    update: () => ({}),
    remove: () => ({}),
  };
  const deps: ProposalDomainDeps = {
    db,
    resourcesNormalizeDeps: {},
    resourcesWrite: noopWrite,
    aggregates: {
      setEnabled: () => ({}),
      aiBudgetUpdate: () => ({}),
      remove: () => ({}),
      findInternalById: () => null,
    },
    subscriptions: {
      update: async () => ({}),
      setEnabled: async () => ({}),
      remove: async () => ({}),
      findNameById: () => null,
    },
    monitors: { create: async () => ({}), update: async () => ({}), setEnabled: async () => ({}) },
    maintenance: { create: () => ({}) },
    statusEvents: {
      create: (input: Record<string, unknown>) => {
        created.push(input);
        return { id: 1 };
      },
    },
    monitorIdsNow: () => new Set([21]),
    groupsNow: () => new Set(['default']),
  };
  const executor: ProposalExecutorDeps = {
    ...deps,
    audit: { write: () => {} },
    warn: () => {},
    now: () => 1_700_000_000_000,
    reloadCapability: (toolName) =>
      db
        .prepare(
          'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
        )
        .get(toolName) as
        { enabled: number; stale: number; schema_hash: string; input_schema: string } | undefined,
    domains: {
      create_status_event: statusEventDomain(deps),
    },
  };
  return { executor, created };
}

/** 状态页事件端到端前置：启用能力行 + 建会话与运行行（外键前提）。 */
function makeStatusEventRun(db: PlatformDatabase): { conversationId: number; runId: number } {
  seedCapabilities(db);
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
        enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES ('create_status_event', 'statusEventsCreate', 'POST', '/api/v1/status-page-events',
       '创建状态页事件的能力描述文字（不少于二十个字符以上的长度）', ?, 'write', 1, 1, ?,
       'route', ?, 0, 0, 0)`,
  ).run(
    JSON.stringify(WRITE_TOOL_INPUT_SCHEMAS.create_status_event),
    JSON.stringify(['通用助手']),
    'x'.repeat(64),
  );
  const conversation = db
    .prepare(
      "INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES ('A7P12', 100, 100)",
    )
    .run() as { lastInsertRowid: number | bigint };
  const conversationId = Number(conversation.lastInsertRowid);
  const run = db
    .prepare(
      `INSERT INTO ai_workbench_runs
         (conversation_id, source, agent_id, agent_reason, status, input, title, model,
          started_by, started_at, created_at)
       VALUES (?, 'conversation', NULL, 'auto', 'running', '发个状态页事件', '', 'm', 'admin', 100, 100)`,
    )
    .run(conversationId) as { lastInsertRowid: number | bigint };
  return { conversationId, runId: Number(run.lastInsertRowid) };
}

/** 审批服务夹具（执行端点路径）。 */
function makeStatusEventAdmin(db: PlatformDatabase, executor: ProposalExecutorDeps) {
  return createProposalAdminService({
    db,
    executor,
    audit: { write: () => {} },
    warn: () => {},
    now: () => 1_700_000_000_000,
  } as Parameters<typeof createProposalAdminService>[0]);
}

test('P1-2 create_status_event 端到端：提案生成 → 审批 → 执行（camelCase body 全链一致）', async (t) => {
  const { db } = makeDb(t);
  const { conversationId, runId } = makeStatusEventRun(db);
  const { executor, created } = makeStatusEventE2E(db);
  const dispatcher = createToolDispatcher({ db, writeTools: createWriteToolPort(executor) });

  // 1) 模型调用提案工具（camelCase body）→ 提案落库。
  const dispatched = (await dispatcher({
    toolName: 'create_status_event',
    args: {
      body: {
        title: '演示事件',
        scopeType: 'all',
        note: '已完成修复，观察中',
      },
    },
    allowedTools: ['create_status_event'],
    signal: new AbortController().signal,
    context: { runId, actor: 'admin', conversationId },
  })) as { proposal: { id: number; status: string } };
  assert.equal(dispatched.proposal.status, 'awaiting_approval');

  // 2) 管理员审批（执行端点路径：approveProposalAdmin → 域端口 execute）→ camelCase body 全链一致。
  const proposalId = dispatched.proposal.id;
  const revision = (
    db
      .prepare('SELECT proposal_revision FROM ai_workbench_proposals WHERE id = ?')
      .get(proposalId) as { proposal_revision: number }
  ).proposal_revision;
  const admin = makeStatusEventAdmin(db, executor);
  const decision = (await admin.approve(
    proposalId,
    { proposalRevision: revision, confirm: true },
    { username: 'admin', ip: '127.0.0.1', requestId: 'req-p12' },
  )) as { data?: { status?: string } };
  assert.equal(decision.data?.status, 'completed', '审批应执行完成');
  const row = db
    .prepare('SELECT status FROM ai_workbench_proposals WHERE id = ?')
    .get(proposalId) as { status: string };
  assert.equal(row.status, 'completed');
  assert.equal(created.length, 1, '执行链收到创建调用');
  const body = created[0];
  assert.deepEqual(
    Object.keys(body).sort(),
    ['note', 'scopeType', 'title'],
    '执行输入与域 schema/契约同命名（camelCase）',
  );
});

/* ------- P1-3/P1-4（修复轮）：monitor 两能力桩端到端（提案 → 审批 → 执行） ------- */

/** monitor 端到端夹具：完整 deps；monitors.create/update 记录调用并返回落库形状。 */
function makeMonitorE2E(db: PlatformDatabase): {
  executor: ProposalExecutorDeps;
  created: Array<Record<string, unknown>>;
  updated: Array<{ id: unknown; body: Record<string, unknown> }>;
} {
  const created: Array<Record<string, unknown>> = [];
  const updated: Array<{ id: unknown; body: Record<string, unknown> }> = [];
  // 既有监控行（update/toggle 的存在性与指纹复核前提；P1-3 create 不依赖）。
  db.prepare(
    `INSERT INTO service_monitors (id, name, name_key, type, group_name, target_cipher,
       target_summary_cipher, created_at, updated_at)
     VALUES (31, '门户监控', 'portal', 'http', 'default', 'cipher', 'sum', 100, 100)`,
  ).run();
  const deps = makeMonitorDomainDeps(db, created, updated);
  const executor: ProposalExecutorDeps = {
    ...deps,
    audit: { write: () => {} },
    warn: () => {},
    now: () => 1_700_000_000_000,
    reloadCapability: (toolName) =>
      db
        .prepare(
          'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
        )
        .get(toolName) as
        { enabled: number; stale: number; schema_hash: string; input_schema: string } | undefined,
    domains: {
      create_monitor: monitorDomain(deps, 'create'),
      update_monitor: monitorDomain(deps, 'update'),
    },
  };
  return { executor, created, updated };
}

/** monitor 域 deps：monitors.create/update 记录调用；其余域空实现（monitor 端到端不触达）。 */
function makeMonitorDomainDeps(
  db: PlatformDatabase,
  created: Array<Record<string, unknown>>,
  updated: Array<{ id: unknown; body: Record<string, unknown> }>,
): ProposalDomainDeps {
  const noopWrite = { create: () => ({}), update: () => ({}), remove: () => ({}) };
  return {
    db,
    resourcesNormalizeDeps: {},
    resourcesWrite: noopWrite,
    aggregates: {
      setEnabled: () => ({}),
      aiBudgetUpdate: () => ({}),
      remove: () => ({}),
      findInternalById: () => null,
    },
    subscriptions: {
      update: async () => ({}),
      setEnabled: async () => ({}),
      remove: async () => ({}),
      findNameById: () => null,
    },
    monitors: {
      create: async (input: Record<string, unknown>) => {
        created.push(input);
        return { monitor: { id: 31, name: String(input.name ?? '监控项') } };
      },
      update: async (id: unknown, input: Record<string, unknown>) => {
        updated.push({ id, body: input });
        return { monitor: { id: Number(id), name: String(input.name ?? '监控项') } };
      },
      setEnabled: async () => ({}),
    },
    maintenance: { create: () => ({}) },
    statusEvents: { create: () => ({}) },
    monitorIdsNow: () => new Set([31]),
    groupsNow: () => new Set(['default']),
  };
}

/** 会话 + 运行行（提案归属外键前提）。 */
function makeWorkbenchRun(
  db: PlatformDatabase,
  input: string,
): {
  conversationId: number;
  runId: number;
} {
  const conversation = db
    .prepare(
      "INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES ('监控演示', 100, 100)",
    )
    .run() as { lastInsertRowid: number | bigint };
  const conversationId = Number(conversation.lastInsertRowid);
  const run = db
    .prepare(
      `INSERT INTO ai_workbench_runs
         (conversation_id, source, agent_id, agent_reason, status, input, title, model,
          started_by, started_at, created_at)
       VALUES (?, 'conversation', NULL, 'auto', 'running', ?, '', 'm', 'admin', 100, 100)`,
    )
    .run(conversationId, input) as { lastInsertRowid: number | bigint };
  return { conversationId, runId: Number(run.lastInsertRowid) };
}

/** monitor 能力行（默认启用、通用助手可见）。 */
function seedMonitorCapability(db: PlatformDatabase, toolName: string): void {
  const op = WRITE_TOOL_OPERATIONS[toolName as keyof typeof WRITE_TOOL_OPERATIONS];
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
        enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'write', ?, 1, ?, 'route', ?, 0, 0, 0)`,
  ).run(
    toolName,
    op.operationId,
    op.method,
    op.path,
    `${toolName} 的能力描述文字（不少于二十个字符以上的长度）`,
    JSON.stringify(WRITE_TOOL_INPUT_SCHEMAS[toolName as keyof typeof WRITE_TOOL_INPUT_SCHEMAS]),
    op.elevated ? 1 : 0,
    JSON.stringify(['通用助手']),
    'x'.repeat(64),
  );
}

test('P1-3 create_monitor 端到端：提案生成 → 审批 → 执行成功（create 豁免目标校验）', async (t) => {
  const { db } = makeDb(t);
  const { conversationId, runId } = makeWorkbenchRun(db, '建个监控');
  seedMonitorCapability(db, 'create_monitor');
  const { executor, created } = makeMonitorE2E(db);
  const dispatcher = createToolDispatcher({ db, writeTools: createWriteToolPort(executor) });
  const dispatched = (await dispatcher({
    toolName: 'create_monitor',
    args: {
      body: {
        name: '门户监控',
        type: 'http',
        target: 'https://demo.example.com/health',
        group: 'default',
        method: 'GET',
        expectedStatus: 200,
        intervalSeconds: 60,
        timeoutSeconds: 10,
        retries: 2,
      },
    },
    allowedTools: ['create_monitor'],
    signal: new AbortController().signal,
    context: { runId, actor: 'admin', conversationId },
  })) as { proposal: { id: number; status: string } };
  assert.equal(dispatched.proposal.status, 'awaiting_approval');
  const admin = makeStatusEventAdmin(db, executor);
  const revision = (
    db
      .prepare('SELECT proposal_revision FROM ai_workbench_proposals WHERE id = ?')
      .get(dispatched.proposal.id) as { proposal_revision: number }
  ).proposal_revision;
  const decision = (await admin.approve(
    dispatched.proposal.id,
    { proposalRevision: revision, confirm: true },
    { username: 'admin', ip: '127.0.0.1', requestId: 'req-p13' },
  )) as { data?: { status?: string } };
  assert.equal(decision.data?.status, 'completed', 'P1-3：create 审批执行应成功');
  assert.equal(created.length, 1, '执行链收到创建调用');
  assert.deepEqual(Object.keys(created[0]).sort(), [
    'expectedStatus',
    'group',
    'intervalSeconds',
    'method',
    'name',
    'retries',
    'target',
    'timeoutSeconds',
    'type',
  ]);
  const row = db
    .prepare('SELECT status FROM ai_workbench_proposals WHERE id = ?')
    .get(dispatched.proposal.id) as { status: string };
  assert.equal(row.status, 'completed');
});

test('P1-4 update_monitor 端到端：提案生成（无 type）→ 审批 → 执行成功（update 跳过 type 硬校验）', async (t) => {
  const { db } = makeDb(t);
  const { conversationId, runId } = makeWorkbenchRun(db, '改监控配置');
  seedMonitorCapability(db, 'update_monitor');
  const { executor, updated } = makeMonitorE2E(db);
  const dispatcher = createToolDispatcher({ db, writeTools: createWriteToolPort(executor) });
  const dispatched = (await dispatcher({
    toolName: 'update_monitor',
    args: {
      id: 31,
      body: { name: '门户监控改', intervalSeconds: 120, timeoutSeconds: 10, retries: 3 },
    },
    allowedTools: ['update_monitor'],
    signal: new AbortController().signal,
    context: { runId, actor: 'admin', conversationId },
  })) as { proposal: { id: number; status: string } };
  assert.equal(dispatched.proposal.status, 'awaiting_approval');
  const admin = makeStatusEventAdmin(db, executor);
  const revision = (
    db
      .prepare('SELECT proposal_revision FROM ai_workbench_proposals WHERE id = ?')
      .get(dispatched.proposal.id) as { proposal_revision: number }
  ).proposal_revision;
  const decision = (await admin.approve(
    dispatched.proposal.id,
    { proposalRevision: revision, confirm: true },
    { username: 'admin', ip: '127.0.0.1', requestId: 'req-p14' },
  )) as { data?: { status?: string } };
  assert.equal(decision.data?.status, 'completed', 'P1-4：update 审批执行应成功');
  assert.equal(updated.length, 1, '执行链收到更新调用');
  assert.equal(String(updated[0].id), '31');
  assert.deepEqual(Object.keys(updated[0].body).sort(), [
    'intervalSeconds',
    'name',
    'retries',
    'timeoutSeconds',
  ]);
  const row = db
    .prepare('SELECT status FROM ai_workbench_proposals WHERE id = ?')
    .get(dispatched.proposal.id) as { status: string };
  assert.equal(row.status, 'completed');
});

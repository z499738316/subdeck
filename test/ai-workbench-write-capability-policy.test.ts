/*
 * 写能力角色可见性端到端（批次 4 返工 P1）：visibleToolNames 曾按角色只读
 * tool_policy 交集把 roleVisibility 已放行的写能力拦掉（not_in_policy），与
 * selectAgentCapabilities 语义不一致——启用写能力并指定角色后提案仍无法生成。
 * 本用例走真实链路：能力行（enabled=1 + role_visibility 指定角色）→ run-launch
 * planStart（selectAgentCapabilities + visibleToolNames）→ 受控上游返回 tool_call →
 * run-loop 用 allowedTools 调真实 dispatcher 写路径 → proposal 落库 + 事件。
 * 临时 DATA_DIR 用后清理；受控上游无真实 key。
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
import { WRITE_TOOL_INPUT_SCHEMAS } from '../src/modules/ai-workbench/tools/write-schemas.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { createWriteToolPort } from '../src/modules/ai-workbench/tools/write-tools.js';
import { selectAgentCapabilities } from '../src/modules/ai-workbench/runtime/conversations.js';
import { visibleToolNames } from '../src/modules/ai-workbench/runtime/agents.js';
import { parseToolPolicy } from '../src/modules/ai-workbench/runtime/agents.js';
import type { ProposalExecutorDeps } from '../src/modules/ai-workbench/proposals/executors.js';
import type { PlatformDatabase } from '../src/types/db.js';

const ACTOR: RequestActor = { username: 'admin', ip: '127.0.0.1', requestId: 'req-p1' };
const ROLE = '通用助手';

interface Fixture {
  db: PlatformDatabase;
  audit: Array<Record<string, unknown>>;
  calls: Array<Record<string, unknown>>;
  toolCalls: Array<{ tool: string; args: Record<string, unknown> }>;
  setScript(
    script: Array<{ content: string; toolCalls?: Array<{ name: string; args: unknown }> }>,
  ): void;
  service: ReturnType<typeof createAiWorkbenchService>;
}

function fakeResponse(payload: unknown) {
  return {
    status: 200,
    ok: true,
    text: async () => JSON.stringify(payload),
    clone: () => ({ body: null }),
  };
}

function seedReadCapabilities(db: PlatformDatabase): void {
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

/** 写能力行：toggle_aggregate，enabled=1 + role_visibility 指定 ROLE（模拟设置页启用并指定角色）。 */
function seedWriteCapability(db: PlatformDatabase): void {
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated, enabled,
        role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES ('toggle_aggregate', 'aggregateSetEnabled', 'PUT', '/api/v1/aggregates/:id/enabled',
             '启停聚合的能力描述文字（不少于二十个字符以上的长度）', ?, 'write', 1, 1,
             ?, 'route', 'hash-1', 0, 0, 0)`,
  ).run(JSON.stringify(WRITE_TOOL_INPUT_SCHEMAS.toggle_aggregate), JSON.stringify([ROLE]));
}

function makeExecutor(
  db: PlatformDatabase,
  executed: Array<Record<string, unknown>>,
): ProposalExecutorDeps {
  const capability = {
    enabled: 1,
    stale: 0,
    schema_hash: 'hash-1',
    input_schema: JSON.stringify(WRITE_TOOL_INPUT_SCHEMAS.toggle_aggregate),
  };
  return {
    db,
    audit: { write: () => {} },
    warn: () => {},
    now: Date.now,
    domains: {
      toggle_aggregate: {
        kind: 'toggle',
        targetType: 'aggregate',
        dryRun: () => ({ ok: true, summary: '启停', targetRevision: 3, targetName: '聚合一号' }),
        checkTarget: (_targetId, expectedRevision) =>
          expectedRevision === 3 ? { ok: true } : { ok: false, code: 'target_changed' },
        execute: (args, targetId) => {
          executed.push({ args, targetId });
          return { ok: true, auditAction: 'aggregate.disable', auditTargetName: '聚合一号' };
        },
        domainAudit: () => ({
          action: 'aggregate.disable',
          targetType: 'aggregate',
          targetId: null,
          targetName: '聚合一号',
          detail: {},
        }),
      },
    },
    reloadCapability: () => capability,
  };
}

/** 受控上游：按脚本依次返回；记录每次请求体（供断言 tools 定义与 tool 结果）。 */
function makeScriptFetch(
  holder: {
    script: Array<{ content: string; toolCalls?: Array<{ name: string; args: unknown }> }>;
  },
  calls: Array<Record<string, unknown>>,
) {
  return (_input: unknown, init?: unknown) => {
    const init_ = init as { body?: unknown } | undefined;
    calls.push(JSON.parse(String(init_?.body ?? '{}')) as Record<string, unknown>);
    const next = holder.script.shift() ?? { content: '完成' };
    const tool_calls = (next.toolCalls ?? []).map((call, index) => ({
      id: `tc-${index}`,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.args) },
    }));
    return Promise.resolve(
      fakeResponse({
        choices: [
          {
            message: { content: next.content, ...(tool_calls.length > 0 ? { tool_calls } : {}) },
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
    );
  };
}

function makeFixture(t: { after(fn: () => unknown): unknown }): Fixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-wb-p1-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  seedReadCapabilities(db);
  seedWriteCapability(db);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const audit: Array<Record<string, unknown>> = [];
  const calls: Array<Record<string, unknown>> = [];
  const toolCalls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const executed: Array<Record<string, unknown>> = [];
  const holder: {
    script: Array<{ content: string; toolCalls?: Array<{ name: string; args: unknown }> }>;
  } = { script: [] };
  const dispatcher = createToolDispatcher({
    db,
    writeTools: createWriteToolPort(makeExecutor(db, executed)),
  });
  const service = createAiWorkbenchService({
    db,
    audit: { write: (entry) => void audit.push(entry as Record<string, unknown>) },
    readAiConfig: () => ({
      baseUrl: 'https://upstream.invalid/v1',
      model: 'unit-model',
      apiKey: 'unit-test-key',
    }),
    callTool: async (input) => {
      toolCalls.push({ tool: input.toolName, args: input.args });
      return dispatcher(input);
    },
    fetchImpl: makeScriptFetch(holder, calls),
    now: () => 1_700_000_000_000,
    warn: () => {},
  });
  return { db, audit, calls, toolCalls, setScript: (next) => (holder.script = next), service };
}

async function waitFor(db: PlatformDatabase, runId: number, timeoutMs = 5_000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = db.prepare('SELECT status FROM ai_workbench_runs WHERE id = ?').get(runId) as {
      status: string;
    };
    if (row.status !== 'running') return row.status;
    if (Date.now() > deadline) throw new Error(`运行 ${runId} 未在 ${timeoutMs}ms 内终态`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

test('返工-P1（语义统一）：roleVisibility 显式放行的写能力不被只读 tool_policy 交集拦截', (t) => {
  const f = makeFixture(t);
  const policy = parseToolPolicy(
    (
      f.db.prepare('SELECT tool_policy FROM ai_workbench_agents WHERE name = ?').get(ROLE) as {
        tool_policy: string;
      }
    ).tool_policy,
  );
  const caps = selectAgentCapabilities(f.db, ROLE, policy);
  const names = visibleToolNames(policy, caps);
  const write = caps.find((row) => row.tool_name === 'toggle_aggregate');
  assert.ok(write, 'selectAgentCapabilities 须包含 roleVisibility 放行的写能力');
  assert.ok(
    names.includes('toggle_aggregate'),
    'visibleToolNames 须包含显式放行的写能力（不被 policy 交集拦）',
  );
  // 对照：未指定该角色的其他角色不可见。
  const otherCaps = selectAgentCapabilities(f.db, '巡检助手', policy);
  assert.equal(
    otherCaps.some((row) => row.tool_name === 'toggle_aggregate'),
    false,
    '未指定角色的写能力零可见',
  );
});

test('返工-P1（端到端）：启用写能力并指定角色 → 模型 tool_call 经真实 dispatcher 生成提案', async (t) => {
  const f = makeFixture(t);
  f.setScript([
    {
      content: '',
      toolCalls: [
        { name: 'toggle_aggregate', args: { id: 7, expectedRevision: 3, enabled: true } },
      ],
    },
    { content: '已发起启停提案，请审批。' },
  ]);
  const conversation = f.service.createConversation({});
  const started = f.service.sendMessage(conversation.id, { content: '把聚合一号停用' }, ACTOR);
  assert.ok('run' in started, `sendMessage 须成功：${JSON.stringify(started)}`);
  const status = await waitFor(f.db, started.run.id);
  assert.equal(status, 'completed');
  // 1) 模型可见工具定义含写能力（buildToolDefinitions 来自 selectAgentCapabilities）。
  const firstCall = f.calls[0] as { tools?: Array<{ function?: { name?: string } }> };
  const toolNames = (firstCall.tools ?? []).map((item) => item.function?.name);
  assert.ok(toolNames.includes('toggle_aggregate'), '上游 tools 定义须含已放行写能力');
  // 2) 分发器真实收到写工具调用，且生成提案（不再 not_in_policy）。
  assert.equal(f.toolCalls.length, 1);
  assert.equal(f.toolCalls[0].tool, 'toggle_aggregate');
  const proposal = f.db
    .prepare(
      'SELECT tool_name, status, risk, kind, run_id, conversation_id FROM ai_workbench_proposals ORDER BY id DESC LIMIT 1',
    )
    .get() as
    | {
        tool_name: string;
        status: string;
        risk: string;
        kind: string;
        run_id: number | null;
        conversation_id: number | null;
      }
    | undefined;
  assert.ok(proposal, '提案须落库');
  assert.equal(proposal.tool_name, 'toggle_aggregate');
  assert.equal(proposal.risk, 'write');
  assert.equal(proposal.status, 'awaiting_approval', 'elevated 启停类初始待审批');
  // 2b) 会话归属链（复验轮 ①）：ToolRunContext.conversationId → 提案落库 conversation_id。
  assert.equal(proposal.run_id, started.run.id, '提案 run_id = 运行 id');
  assert.equal(proposal.conversation_id, conversation.id, '提案 conversation_id = 运行所属会话');
  // 3) 工具结果交还模型（第二轮请求 messages 含 tool 消息，无 not_in_policy 失败）。
  const secondCall = JSON.stringify(f.calls[1] ?? {});
  assert.ok(!secondCall.includes('not_in_policy'), '不得落入 not_in_policy 失败');
  assert.ok(secondCall.includes('proposal'), '工具结果信封提及提案');
  // 4) 事件含 proposal.created（写路径真实事件）。
  const eventTypes = (
    f.db
      .prepare('SELECT type FROM ai_workbench_run_events WHERE run_id = ?')
      .all(started.run.id) as Array<{
      type: string;
    }>
  ).map((row) => row.type);
  assert.ok(eventTypes.includes('proposal.created'), '运行事件须含 proposal.created');
});

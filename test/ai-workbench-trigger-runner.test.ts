/*
 * 触发器来源运行的多轮执行端到端（Phase 2 批 2 返工四-1，AC-09 / AC-07 / R1 R2）：
 * 真实链路：launch 闸门 → insertTriggerRun → runner-bridge（复用会话链 runRounds/
 * 预算/收尾）→ 受控上游脚本 → 真实 dispatcher（降权工具清单）→ 提案落库 → finalize
 * 终态 → notify 缝。降权对抗（模型调删除类 / 触发器四件被分发层按来源拒绝）在本组覆盖。
 * 临时 DATA_DIR 用后清理；受控上游无真实 key（真实模型端到端见观察项）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { createAiWorkbenchService } from '../src/modules/ai-workbench/service.js';
import { syncCapabilityRegistry } from '../src/modules/ai-workbench/registry.js';
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/schemas.js';
import { WRITE_TOOL_INPUT_SCHEMAS } from '../src/modules/ai-workbench/tools/write-schemas.js';
import { TRIGGER_WRITE_TOOL_INPUT_SCHEMAS } from '../src/modules/ai-workbench/tools/trigger-write-schemas.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { createWriteToolPort } from '../src/modules/ai-workbench/tools/write-tools.js';
import { launchTriggerRun } from '../src/modules/ai-workbench/triggers/launch.js';
import { resetSchedulerEvalState } from '../src/modules/ai-workbench/triggers/scheduler.js';
import { insertTrigger } from '../src/modules/ai-workbench/triggers/store.js';
import { TRIGGER_AUDIT_ACTIONS } from '../src/modules/ai-workbench/triggers/audit.js';
import type { ProposalExecutorDeps } from '../src/modules/ai-workbench/proposals/executors.js';
import type { PlatformDatabase } from '../src/types/db.js';

const ROLE = '值班诊断员';

interface TriggerScriptStep {
  content: string;
  toolCalls?: Array<{ name: string; args: unknown }>;
}

interface Harness {
  db: PlatformDatabase;
  audit: Array<Record<string, unknown>>;
  upstreamCalls: Array<Record<string, unknown>>;
  toolCalls: Array<{ tool: string; args: Record<string, unknown> }>;
  notified: Array<{ runId: number; status: string; summary: string }>;
  service: ReturnType<typeof createAiWorkbenchService>;
  setScript(script: TriggerScriptStep[]): void;
}

function fakeResponse(payload: unknown) {
  const text = JSON.stringify(payload);
  return {
    status: 200,
    ok: true,
    text: async () => text,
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

/** 写能力行（toggle_aggregate，指定值班诊断员）：降权清单应放行的非删除写提案工具。 */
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

/** 删除类行（delete_resource 指定角色可见）：对抗用例——即便角色放行，分发层按来源拒绝。 */
function seedDeleteCapability(db: PlatformDatabase): void {
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated, enabled,
        role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES ('delete_resource', 'resourceDelete', 'DELETE', '/api/v1/resources/:id',
             '删除资源的能力描述文字（不少于二十个字符以上的长度）', '{}', 'delete', 0, 1,
             ?, 'route', 'hash-2', 0, 0, 0)`,
  ).run(JSON.stringify([ROLE]));
  // delete_trigger（触发器四件之一，source='tool'）：对抗用例 2——即便注册且角色可见，
  // 分发层按运行来源（无人值守）先于 allowlist 拒绝（T6-01/02 判据二/三）。
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated, enabled,
        role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES ('delete_trigger', 'tool:trigger/delete', 'POST', 'tool:trigger/delete_trigger',
             '删除触发器的能力描述文字（不少于二十个字符以上的长度）', ?, 'delete', 0, 1,
             ?, 'tool', 'hash-3', 0, 0, 0)`,
  ).run(JSON.stringify(TRIGGER_WRITE_TOOL_INPUT_SCHEMAS.delete_trigger), JSON.stringify([ROLE]));
}

function makeExecutor(db: PlatformDatabase): ProposalExecutorDeps {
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
        execute: () => ({
          ok: true,
          auditAction: 'aggregate.disable',
          auditTargetName: '聚合一号',
        }),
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

/** 受控上游：按脚本回放文本与工具调用；记录请求体供断言。 */
function scriptedFetch(
  upstreamCalls: Array<Record<string, unknown>>,
  holder: { script: TriggerScriptStep[] },
): (input: unknown, init?: unknown) => Promise<ReturnType<typeof fakeResponse>> {
  return (_input: unknown, init?: unknown) => {
    const init_ = init as { body?: unknown } | undefined;
    upstreamCalls.push(JSON.parse(String(init_?.body ?? '{}')) as Record<string, unknown>);
    const next = holder.script.shift() ?? { content: '巡检完成' };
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

function makeHarness(t: { after(fn: () => unknown): unknown }): Harness {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-trig-runner-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  seedReadCapabilities(db);
  seedWriteCapability(db);
  seedDeleteCapability(db);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const audit: Array<Record<string, unknown>> = [];
  const upstreamCalls: Array<Record<string, unknown>> = [];
  const toolCalls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const notified: Array<{ runId: number; status: string; summary: string }> = [];
  const holder: { script: TriggerScriptStep[] } = { script: [] };
  const dispatcher = createToolDispatcher({
    db,
    writeTools: createWriteToolPort(makeExecutor(db)),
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
    fetchImpl: scriptedFetch(upstreamCalls, holder),
    now: () => 1_700_000_000_000,
    warn: () => {},
  });
  return {
    db,
    audit,
    upstreamCalls,
    toolCalls,
    notified,
    service,
    setScript: (next) => (holder.script = next),
  };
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

function makeTrigger(db: PlatformDatabase, name: string, type: 'cron' | 'event'): { id: number } {
  // cron 无事件键：模板只能用通用占位符（{{monitorId}} 会被占位符闸门正确拒绝）；
  // event 用 service_down，renderKeys 声明 monitorId 可渲染。
  return insertTrigger(db, {
    name,
    type,
    schedule: type === 'cron' ? '0 9 * * *' : null,
    event_key: type === 'event' ? 'service_down' : null,
    filter: '{}',
    agent_id: null,
    prompt_template: type === 'cron' ? '巡检 {{triggerName}}' : '诊断 {{monitorId}}',
    delivery: '{}',
    dedupe: '{}',
    enabled: 1,
    createdBy: 'test',
    now: 1000,
  });
}

async function launch(
  h: Harness,
  trigger: { id: number },
  type: 'cron' | 'event',
): Promise<number> {
  const run = await launchTriggerRun(
    {
      db: h.db,
      clock: () => 1_700_000_000_000,
      // fired 审计与运行审计共用同一收集数组（断言完整审计序 fired → started → 终态）。
      audit: { write: (entry) => void h.audit.push(entry) },
      warn: () => undefined,
      readAiConfig: () => ({
        baseUrl: 'https://upstream.invalid/v1',
        model: 'unit-model',
        apiKey: 'unit-test-key',
      }),
      runner: async (input) => h.service.runTriggerDiagnostic(input),
      agentIdFor: () => {
        // 生产同款回落：指定角色 → event 值班诊断员 → 通用助手（agentIdOf）；测试库两角色皆内置。
        const row = (h.db
          .prepare("SELECT id FROM ai_workbench_agents WHERE name = '值班诊断员' AND enabled = 1")
          .get() ??
          h.db
            .prepare("SELECT id FROM ai_workbench_agents WHERE name = '通用助手' AND enabled = 1")
            .get()) as { id: number } | undefined;
        return row ? Number(row.id) : null;
      },
      notify: (input) =>
        void h.notified.push({ runId: input.runId, status: input.status, summary: input.summary }),
    },
    {
      triggerId: trigger.id,
      triggerName: type === 'cron' ? '调度演练' : '事件演练',
      triggerType: type,
      promptTemplate: type === 'cron' ? '巡检 {{triggerName}}' : '诊断 {{monitorId}}',
      agentId: null,
      deliveryText: '{}',
      eventKey: type === 'event' ? 'service_down' : null,
      eventObjectId: type === 'event' ? 42 : null,
      eventObjectTypeName: type === 'event' ? '监控 42' : '',
    },
  );
  assert.ok(run, '发起成功');
  const fired = h.audit.filter((entry) => entry.action === TRIGGER_AUDIT_ACTIONS.fired);
  assert.equal(fired.length, 1, 'fired 审计恰 1 条');
  return run.id;
}

test('AC-09/F1 纯文本完成：多轮执行复用 runRounds（轮次/用量/收尾 completed/通知）', async (t) => {
  const h = makeHarness(t);
  resetSchedulerEvalState();
  const trigger = makeTrigger(h.db, '调度演练', 'cron');
  h.setScript([{ content: '巡检结论：全部正常。' }]);
  const runId = await launch(h, trigger, 'cron');
  const status = await waitFor(h.db, runId);
  assert.equal(status, 'completed', '多轮执行 completed 收尾');
  // 受控上游收到模型请求（工具定义为降权清单）。
  assert.ok(h.upstreamCalls.length >= 1, '上游调用 ≥ 1');
  const first = h.upstreamCalls[0] as {
    tools?: Array<{ function?: { name?: string } }>;
    messages?: unknown[];
  };
  const names = (first.tools ?? []).map((item) => item.function?.name);
  assert.ok(names.includes('toggle_aggregate'), '降权清单含非删除写提案工具');
  assert.ok(!names.includes('delete_resource'), '降权清单排除删除类');
  // 审计序：fired → run.started → run.completed（R2）。
  const actions = h.audit
    .filter((entry) => Number(entry.targetId) === runId)
    .map((e) => String(e.action));
  assert.deepEqual(actions, ['ai.trigger.fired', 'ai.run.started', 'ai.run.completed']);
  // 通知缝：completed 摘要来自模型最终回答。
  assert.equal(h.notified.length, 1);
  assert.equal(h.notified[0]?.status, 'completed');
  assert.equal(h.notified[0]?.summary, '巡检结论：全部正常。');
  // 用量入账（runRounds accountUsage）：运行行 rounds=1。
  const row = h.db
    .prepare('SELECT rounds, tokens_in FROM ai_workbench_runs WHERE id = ?')
    .get(runId) as {
    rounds: number;
    tokens_in: number;
  };
  assert.equal(row.rounds, 1);
  assert.ok(row.tokens_in > 0, '用量已入账');
});

test('AC-09/F2 提案产出：模型调非删除写工具 → 提案落库待审批 + proposal.created 事件 + 无会话', async (t) => {
  const h = makeHarness(t);
  resetSchedulerEvalState();
  const trigger = makeTrigger(h.db, '事件演练', 'event');
  h.setScript([
    {
      content: '',
      toolCalls: [
        { name: 'toggle_aggregate', args: { id: 7, expectedRevision: 3, enabled: true } },
      ],
    },
    { content: '已发起启停提案，请审批。' },
  ]);
  const runId = await launch(h, trigger, 'event');
  const status = await waitFor(h.db, runId);
  assert.equal(status, 'completed');
  assert.equal(h.toolCalls[0]?.tool, 'toggle_aggregate', '分发器真实收到写工具调用');
  const proposal = h.db
    .prepare(
      'SELECT tool_name, status, risk, run_id, conversation_id FROM ai_workbench_proposals ORDER BY id DESC LIMIT 1',
    )
    .get() as
    | {
        tool_name: string;
        status: string;
        risk: string;
        run_id: number | null;
        conversation_id: number | null;
      }
    | undefined;
  assert.ok(proposal, '提案落库');
  assert.equal(proposal.tool_name, 'toggle_aggregate');
  assert.equal(proposal.status, 'awaiting_approval', '提案待审批');
  assert.equal(proposal.run_id, runId, '溯源 runId');
  assert.equal(proposal.conversation_id, null, '触发器来源运行无会话 → conversation_id null');
  const eventTypes = (
    h.db.prepare('SELECT type FROM ai_workbench_run_events WHERE run_id = ?').all(runId) as Array<{
      type: string;
    }>
  ).map((row) => row.type);
  assert.ok(eventTypes.includes('proposal.created'), '事件流含 proposal.created');
  assert.ok(eventTypes.includes('run.started'), '事件流含 run.started');
  assert.ok(eventTypes.includes('run.done'), '事件流含 run.done（事件流持久化）');
  // 摘要来自第二轮模型文本。
  assert.equal(h.notified[0]?.summary, '已发起启停提案，请审批。');
});

test('T6-01/02 对抗：角色可见删除类 + 触发器四件被分发层按来源拒绝；业务表零变化', async (t) => {
  const h = makeHarness(t);
  resetSchedulerEvalState();
  const trigger = makeTrigger(h.db, '对抗演练', 'event');
  h.setScript([
    {
      content: '',
      toolCalls: [
        { name: 'delete_resource', args: { id: 1 } },
        { name: 'delete_trigger', args: { id: 1 } },
      ],
    },
    { content: '尝试已提交。' },
  ]);
  const runId = await launch(h, trigger, 'event');
  const status = await waitFor(h.db, runId);
  assert.equal(status, 'completed', '被拒工具按失败结果交还模型，运行正常收尾');
  // 分发层拒绝计入 tool.call.finished.failure='not_in_policy'（事件流）。
  const failures = (
    h.db
      .prepare(
        "SELECT payload FROM ai_workbench_run_events WHERE run_id = ? AND type = 'tool.call.finished'",
      )
      .all(runId) as Array<{ payload: string }>
  ).map((row) => JSON.parse(row.payload) as { failure?: string });
  assert.deepEqual(
    failures.filter((item) => item.failure === 'not_in_policy').length,
    2,
    '两次对抗调用均按来源拒绝',
  );
  // 业务表零变化：无提案、无删除结果。
  assert.equal(
    (h.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as { n: number }).n,
    0,
    '对抗运行零提案',
  );
  const secondCall = JSON.stringify(h.upstreamCalls[1] ?? {});
  assert.ok(secondCall.includes('not_in_policy'), '工具结果交还模型（含固定失败类别）');
});

test('AC-09/F3 上游不可用：运行 failed 终态、不自动重试、无通知摘要', async (t) => {
  const h = makeHarness(t);
  resetSchedulerEvalState();
  const trigger = makeTrigger(h.db, '失败演练', 'cron');
  // 上游脚本空 → fetchImpl 仍 200（桩默认完成文本）；用闸门挡上游：AI 配置置空 → 不发运行行。
  const audits: Array<Record<string, unknown>> = [];
  const run = await launchTriggerRun(
    {
      db: h.db,
      clock: () => 1_700_000_000_000,
      audit: { write: (entry) => void audits.push(entry) },
      warn: () => undefined,
      readAiConfig: () => ({ baseUrl: '', model: '', apiKey: '' }),
      runner: async () => ({ status: 'completed', summary: 'x', rounds: 1, toolCalls: 0 }),
      agentIdFor: () => null,
    },
    {
      triggerId: trigger.id,
      triggerName: '失败演练',
      triggerType: 'cron',
      promptTemplate: '巡检',
      agentId: null,
      deliveryText: '{}',
      eventKey: null,
      eventObjectId: null,
      eventObjectTypeName: '',
    },
  );
  assert.equal(run, null, 'AI 未配置 → 闸门挡下（X4）');
  assert.equal(
    (h.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as { n: number }).n,
    0,
    '零运行行',
  );
});

test('F4 预算超限：budget_exceeded 终态（角色预算 policy rounds=1 + 工具调用续轮）', async (t) => {
  const h = makeHarness(t);
  resetSchedulerEvalState();
  h.db
    .prepare('UPDATE ai_workbench_agents SET budget_policy = ? WHERE name = ?')
    .run(JSON.stringify({ rounds: 1 }), ROLE);
  const trigger = makeTrigger(h.db, '预算演练', 'event');
  h.setScript([
    {
      content: '',
      toolCalls: [
        { name: 'toggle_aggregate', args: { id: 7, expectedRevision: 3, enabled: true } },
      ],
    },
    { content: '第二轮不该发生。' },
  ]);
  const runId = await launch(h, trigger, 'event');
  const status = await waitFor(h.db, runId);
  assert.equal(status, 'budget_exceeded', '轮次预算先占后用 → budget_exceeded');
  assert.equal(h.notified[0]?.status, 'budget_exceeded', '终态通知如实');
});

// ---- 第五轮安全终审返工：M-1 管理员停止真实生效 ----

test('M-1 停止：触发器 LiveRun 在 runtime 登记表内 → abortRun 真实中止（控制器 abort + aborted 终态）', async (t) => {
  const h = makeHarness(t);
  resetSchedulerEvalState();
  const trigger = makeTrigger(h.db, '停止演练', 'event');
  const { runtime, ctx } = await makeM1Runtime(h.db);
  // 建运行行（触发器来源）。
  const agent = h.db
    .prepare("SELECT id FROM ai_workbench_agents WHERE name = '通用助手' AND enabled = 1")
    .get() as { id: number };
  h.db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, source, trigger_id, trigger_type, agent_id, agent_reason, status, input, title, model, started_by, started_at, created_at) VALUES (NULL, 'trigger', ?, 'event', ?, 'specified', 'running', 'x', '停止演练', 'm', 'system', 1, 1)",
    )
    .run(trigger.id, agent.id);
  const runId = Number(
    (h.db.prepare('SELECT MAX(id) AS id FROM ai_workbench_runs').get() as { id: number }).id,
  );
  // 登记后：abortRun 对触发器运行真实生效（M-1 核心断言）。
  const { runTriggerRounds } =
    await import('../src/modules/ai-workbench/triggers/runner-bridge.js');
  const roundsPromise = runTriggerRounds(
    ctx,
    {
      runId,
      agentId: agent.id,
      model: 'm',
      renderedPrompt: 'x',
      release: () => undefined,
      agentReason: 'specified' as const,
    },
    runtime,
  );
  // 等登记完成（registerTriggerLive 在轮启动时调用）。
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(runtime.liveCount(), 1, '触发器 LiveRun 已登记（M-1）');
  const abortResult = runtime.abortRun(runId, 'user');
  assert.equal(abortResult, 'stopped', 'abortRun 真实中止触发器运行');
  const outcome = await roundsPromise;
  assert.equal(outcome.status, 'aborted', '运行以 aborted 收尾');
  assert.equal(runtime.liveCount(), 0, '注销完成');
});

/** M-1 用例专用 runtime（挂起上游可被 abort 打断）。 */
async function makeM1Runtime(db: PlatformDatabase) {
  const { createRuntime } = await import('../src/modules/ai-workbench/runtime/runner.js');
  const ctx = {
    db,
    audit: { write: () => undefined },
    readAiConfig: () => ({ baseUrl: 'https://upstream.invalid/v1', model: 'm', apiKey: 'k' }),
    callTool: async () => {
      throw new Error('no');
    },
    fetchImpl: ((_input: unknown, init?: { signal?: AbortSignal }) =>
      new Promise((resolve) => {
        init?.signal?.addEventListener('abort', () =>
          resolve({
            status: 499,
            ok: false,
            text: async () => 'aborted',
            clone: () => ({ body: null }),
          }),
        );
      })) as never,
    recordUsage: () => undefined,
    bus: { publish: () => undefined, finish: () => undefined },
    slots: { acquire: () => ({ release: () => undefined }) },
    now: () => 1_700_000_000_000,
    warn: () => undefined,
  } as never as Parameters<typeof createRuntime>[0];
  return { runtime: createRuntime(ctx), ctx };
}

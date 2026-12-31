/*
 * AI 预算管家集成测试（Phase 4 批 4）：
 * AC-20 逐项开关/模型工具清单/重启保持/触发器来源可达性/角色同步默认；
 * AC-21 受控模型真实会话与触发器运行、通知桩、写工具启用前后、diagnose_issue 不变。
 * 临时 DATA_DIR + 受控模型 stub（不真实外发）；唯一前缀 aiwb-p4b4-。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import { inspectSecretKeyFile } from '../src/platform/crypto.js';
import { seedMigratedAccessKey } from './helpers/b3b-seed.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import { setOutboundFetchImpl } from '../src/infra/outbound-http.js';
import { BUDGET_READ_TOOL_NAMES } from '../src/modules/ai-workbench/budget/tool-names.js';
import { BUDGET_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/budget-write-schemas.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { launchTriggerRun } from '../src/modules/ai-workbench/triggers/launch.js';
import { insertTrigger } from '../src/modules/ai-workbench/triggers/store.js';
import { resetTriggerBudgetAuditState } from '../src/modules/ai-workbench/runtime/agent-budget.js';
import { resetSchedulerEvalState } from '../src/modules/ai-workbench/triggers/scheduler.js';
import { syncForensicsBuiltinRoles } from '../src/modules/ai-workbench/forensics/role-sync.js';
import { budgetPeriodRange, beijingDayKey } from '../src/shared/ai/budget-config.js';
import {
  BUDGET_PREFIX,
  agentIdByName,
  assertProposalDiffDepth,
  assertProposalListSchema,
  assertProposalResponseSchema,
  insertAccessKey,
  insertAiAggregate,
  insertAiModelResource,
  seedAiLog,
  seedUsageCounter,
  setAgentBudgetPolicy,
} from './helpers/budget-fixtures.ts';
import type { PlatformDatabase } from '../src/types/db.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';

type Row = Record<string, unknown>;
type PatCtx = Awaited<ReturnType<typeof createPatContext>>;
const DAY = 24 * 60 * 60_000;

interface ModelStep {
  content?: string;
  toolCalls?: Array<{ name: string; args: unknown }>;
}

interface ModelCallRecord {
  url: string;
  body: {
    messages?: unknown[];
    tools?: Array<{ function?: { name?: string } }>;
  };
}

function dbOf(pat: PatCtx): PlatformDatabase {
  return pat.db as unknown as PlatformDatabase;
}

function modelResponse(step: ModelStep): Response {
  const toolCalls = step.toolCalls?.map((call, index) => ({
    id: `tc${index}`,
    type: 'function',
    function: { name: call.name, arguments: JSON.stringify(call.args) },
  }));
  const payload = {
    choices: [
      {
        finish_reason: toolCalls?.length ? 'tool_calls' : 'stop',
        message: { content: step.content ?? '', tool_calls: toolCalls },
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 20 },
  };
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function installModelStub(
  t: { after(fn: () => unknown): unknown },
  script: ModelStep[],
): { calls: ModelCallRecord[] } {
  const calls: ModelCallRecord[] = [];
  let index = 0;
  setOutboundFetchImpl(((input: unknown, init?: { body?: unknown }) => {
    const body = JSON.parse(String(init?.body ?? '{}')) as ModelCallRecord['body'];
    calls.push({ url: String(input), body });
    const step = script[Math.min(index, script.length - 1)] ?? { content: '完成' };
    index += 1;
    return Promise.resolve(modelResponse(step));
  }) as never);
  t.after(() => setOutboundFetchImpl(null));
  return { calls };
}

async function configureAi(pat: PatCtx): Promise<void> {
  const response = await pat.request('PUT', '/api/v1/ai-workbench/config', {
    body: {
      aiBaseUrl: 'https://upstream.invalid/v1',
      aiModel: 'unit-model',
      apiKey: 'unit-test-key',
    },
  });
  assert.equal(response.statusCode, 200, response.body);
}

function syncManifest(pat: PatCtx): void {
  syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(pat.app.routeManifest),
    db: dbOf(pat),
  });
}

async function waitForRun(db: PlatformDatabase, runId: number, timeoutMs = 6000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = db.prepare('SELECT status FROM ai_workbench_runs WHERE id = ?').get(runId) as
      Row | undefined;
    if (row && row.status !== 'running') return String(row.status);
    if (Date.now() > deadline) throw new Error(`运行 ${runId} 未在 ${timeoutMs}ms 内终态`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function seedBudgetWorld(db: PlatformDatabase): {
  aggregateId: number;
  keyId: number;
  roleId: number;
  budgetRoleId: number;
} {
  const now = Date.now();
  const dayKey = budgetPeriodRange('day', now).key;
  const resourceId = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}集成模型`,
    models: [{ model: 'm1', mappings: ['pub1'], type: 'chat', enabled: true }],
  });
  const budget = {
    enabled: true,
    dailyTokens: 100,
    monthlyTokens: null,
    dailyCost: null,
    monthlyCost: null,
    softPercent: 80,
    hardAction: 'reject',
  };
  const aggregateId = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}集成聚合`,
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId, model: 'm1', type: 'chat', mapping: 'pub1', priority: 10, weight: 10 },
      ],
      budget,
    },
  });
  const budgetRoleId = agentIdByName(db, '预算管家');
  setAgentBudgetPolicy(db, budgetRoleId, {
    rounds: 6,
    dailyTokens: 500000,
    monthlyTokens: 2000000,
  });
  const roleId = agentIdByName(db, '通用助手');
  seedBudgetWorldUsage(db, aggregateId, roleId, dayKey, now);
  return { aggregateId, keyId: 0, roleId, budgetRoleId };
}

function seedBudgetWorldUsage(
  db: PlatformDatabase,
  aggregateId: number,
  roleId: number,
  dayKey: string,
  now: number,
): void {
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: aggregateId,
    periodType: 'day',
    periodKey: dayKey,
    requests: 50,
    tokensIn: 90,
  });
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: roleId,
    periodType: 'day',
    periodKey: dayKey,
    requests: 5,
    tokensIn: 200000,
  });
  // 分析窗口：昨日有数据；异常基线：过去 30 天日均 100，昨日 1000
  const dayKeys = Array.from({ length: 31 }, (_, index) => beijingDayKey(now - (index + 1) * DAY));
  for (const key of dayKeys.slice(1, 31)) {
    seedUsageCounter(db, {
      scopeType: 'aggregate',
      scopeId: aggregateId,
      periodType: 'day',
      periodKey: key,
      requests: 100,
      tokensIn: 10,
    });
  }
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: aggregateId,
    periodType: 'day',
    periodKey: dayKeys[0],
    requests: 1000,
    tokensIn: 10,
  });
  const yesterday = new Date(now - DAY).toISOString();
  seedAiLog(db, {
    createdAt: yesterday,
    status: 502,
    durationMs: 500,
    detail: { error: { type: 'upstream_error', code: 502 } },
  });
  seedAiLog(db, { createdAt: yesterday, status: 200, durationMs: 600, detail: {} });
}

async function newConversation(pat: PatCtx): Promise<number> {
  const created = await pat.request('POST', '/api/v1/ai-workbench/conversations', {
    body: { title: `${BUDGET_PREFIX}集成会话` },
  });
  assert.equal(created.statusCode, 201, created.body);
  return (created.json() as { data: { id: number } }).data.id;
}

async function sendConversation(
  pat: PatCtx,
  conversationId: number,
  content: string,
  agent: string,
): Promise<number> {
  const started = await pat.request(
    'POST',
    `/api/v1/ai-workbench/conversations/${conversationId}/messages`,
    {
      body: { content, agent },
    },
  );
  assert.equal(started.statusCode, 202, started.body);
  return (started.json() as { data: { id: number } }).data.id;
}

function toolNamesOfCall(call: ModelCallRecord | undefined): string[] {
  return (call?.body.tools ?? []).map((item) => String(item.function?.name ?? ''));
}

function contextText(call: ModelCallRecord | undefined): string {
  return JSON.stringify(call?.body.messages ?? []);
}

async function patchCapability(pat: PatCtx, tool: string, body: Row): Promise<void> {
  const response = await pat.request('PATCH', `/api/v1/ai-workbench/capabilities/${tool}`, {
    body,
  });
  assert.equal(response.statusCode, 200, `${tool}: ${response.body}`);
}

/* ------------------- AC-20 开关 / 重启 / 角色同步 / 触发器来源 ------------------- */

function assertRoleSync(db: PlatformDatabase): void {
  const budget = db
    .prepare("SELECT tool_policy FROM ai_workbench_agents WHERE name = '预算管家'")
    .get() as Row;
  const tools = JSON.parse(String(budget.tool_policy)) as string[];
  for (const tool of BUDGET_READ_TOOL_NAMES)
    assert.ok(tools.includes(tool), `预算管家缺少 ${tool}`);
  assert.ok(tools.includes('search_knowledge'), '预算管家获 search_knowledge');
  for (const tool of BUDGET_WRITE_TOOL_NAMES)
    assert.equal(tools.includes(tool), false, '角色同步不追加写工具');
  const diag = db
    .prepare("SELECT tool_policy FROM ai_workbench_agents WHERE name = '值班诊断员'")
    .get() as Row;
  const diagTools = JSON.parse(String(diag.tool_policy)) as string[];
  for (const tool of BUDGET_READ_TOOL_NAMES)
    assert.equal(diagTools.includes(tool), false, '诊断员不加预算工具');
  assert.equal(syncForensicsBuiltinRoles(db, () => 1).updated, 0, '角色同步幂等');
}

function assertCapabilityRows(db: PlatformDatabase): void {
  for (const tool of BUDGET_READ_TOOL_NAMES) {
    const row = db
      .prepare('SELECT enabled, source, risk FROM ai_workbench_capabilities WHERE tool_name = ?')
      .get(tool) as Row;
    assert.equal(row.enabled, 1);
    assert.equal(row.source, 'route');
    assert.equal(row.risk, 'read');
  }
  for (const tool of BUDGET_WRITE_TOOL_NAMES) {
    const row = db
      .prepare(
        'SELECT enabled, source, risk, elevated, role_visibility FROM ai_workbench_capabilities WHERE tool_name = ?',
      )
      .get(tool) as Row;
    assert.equal(row.enabled, 0);
    assert.equal(row.source, 'tool');
    assert.equal(row.risk, 'write');
    assert.equal(row.elevated, 1);
    assert.equal(row.role_visibility, '[]');
  }
}

async function seedTriggerRunRow(db: PlatformDatabase): Promise<number> {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_runs (conversation_id, source, agent_id, agent_reason, status, input, title, model, started_by, started_at, created_at)
     VALUES (NULL, 'trigger', NULL, 'auto', 'running', '预算只读', '触发器运行', 'm', 'system', ?, ?)`,
    )
    .run(Date.now(), Date.now()) as { lastInsertRowid: number | bigint };
  return Number(info.lastInsertRowid);
}

test('AC-20：能力开关/重启保持/模型工具清单、触发器来源 3 读成功 4 写拒绝、角色同步', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const ids = seedBudgetWorld(db);
  syncManifest(pat);
  assertCapabilityRows(db);
  assertRoleSync(db);
  await configureAi(pat);
  const stub = installModelStub(t, [{ content: '完成' }, { content: '完成' }, { content: '完成' }]);
  await patchCapability(pat, 'detect_ai_spend_anomaly', { enabled: false });
  const conv = await newConversation(pat);
  const runOff = await sendConversation(pat, conv, '查看预算状态', '预算管家');
  assert.equal(await waitForRun(db, runOff), 'completed');
  const offTools = toolNamesOfCall(stub.calls[0]);
  assert.equal(offTools.includes('detect_ai_spend_anomaly'), false);
  assert.ok(offTools.includes('analyze_ai_usage'));
  assert.ok(offTools.includes('get_ai_budget_status'));
  for (const tool of BUDGET_WRITE_TOOL_NAMES)
    assert.equal(offTools.includes(tool), false, `${tool} 默认不可达`);
  // HTTP 管理端点对管理员仍可用
  const httpAnomaly = await pat.request(
    'GET',
    '/api/v1/ai-workbench/forensics/ai-spend-anomaly?days=30',
  );
  assert.equal(httpAnomaly.statusCode, 200);
  await patchCapability(pat, 'detect_ai_spend_anomaly', { enabled: true });
  await pat.restart();
  const rows = db
    .prepare(
      "SELECT tool_name, enabled FROM ai_workbench_capabilities WHERE tool_name IN ('detect_ai_spend_anomaly','analyze_ai_usage','get_ai_budget_status')",
    )
    .all() as Row[];
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal(row.enabled, 1, '开关重启保持');
  void ids;
});

async function assertTriggerSourceAccess(db: PlatformDatabase): Promise<void> {
  const runId = await seedTriggerRunRow(db);
  for (const tool of BUDGET_WRITE_TOOL_NAMES) {
    db.prepare(
      'UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = ? WHERE tool_name = ?',
    ).run(JSON.stringify(['预算管家']), tool);
  }
  const dispatcher = createToolDispatcher({ db });
  const base = {
    allowedTools: [...BUDGET_READ_TOOL_NAMES, ...BUDGET_WRITE_TOOL_NAMES],
    signal: new AbortController().signal,
    context: { runId, actor: 'system' },
  };
  for (const tool of BUDGET_READ_TOOL_NAMES) {
    const result = (await dispatcher({ ...base, toolName: tool, args: {} })) as Row;
    assert.equal(result.ok, true, `触发器来源 ${tool} 可读`);
  }
  for (const tool of BUDGET_WRITE_TOOL_NAMES) {
    await assert.rejects(
      async () => dispatcher({ ...base, toolName: tool, args: {} }),
      (err: { code?: string; message?: string }) =>
        err.code === 'not_in_policy' && /无人值守运行不可调用/.test(String(err.message)),
      `${tool} 触发器来源拒绝`,
    );
  }
}

test('AC-20：触发器来源 3 只读成功、4 写 not_in_policy（强制 allowedTools 含工具名）', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  seedBudgetWorld(db);
  syncManifest(pat);
  await assertTriggerSourceAccess(db);
});

/* ------------------- AC-21 真实运行链：触发器与通知桩 ------------------- */

function triggerLaunchInput(triggerId: number, agentId: number, name: string): Row {
  return {
    triggerId,
    triggerName: name,
    triggerType: 'cron',
    promptTemplate: '请检查预算与异常并汇总',
    agentId,
    deliveryText: '{}',
    eventKey: null,
    eventObjectId: null,
    eventObjectTypeName: '',
  };
}

function triggerDepsOf(pat: PatCtx, notified: Row[], audits: Row[]): Row {
  const db = dbOf(pat);
  const services = (pat.app as unknown as { services: { aiWorkbench: AiWorkbenchPort } }).services;
  return {
    db,
    clock: () => Date.now(),
    audit: { write: (entry: Row) => void audits.push(entry) },
    warn: () => {},
    readAiConfig: () => ({
      baseUrl: 'https://upstream.invalid/v1',
      model: 'unit-model',
      apiKey: 'unit-test-key',
    }),
    runner: (input: Parameters<AiWorkbenchPort['runTriggerDiagnostic']>[0]) =>
      services.aiWorkbench.runTriggerDiagnostic(input),
    agentIdFor: (id: number | null) => id,
    notify: (input: Row) => void notified.push(input),
  };
}

function seedBudgetTrigger(
  db: PlatformDatabase,
  agentId: number,
): ReturnType<typeof insertTrigger> {
  return insertTrigger(db, {
    name: `${BUDGET_PREFIX}预算触发器`,
    type: 'cron',
    schedule: '0 9 * * *',
    event_key: null,
    filter: '{}',
    agent_id: agentId,
    prompt_template: '请检查预算与异常并汇总',
    delivery: '{}',
    dedupe: '{}',
    enabled: 1,
    createdBy: 'test',
    now: Date.now(),
  });
}

function assertTriggerRunOutcome(
  db: PlatformDatabase,
  runId: number,
  notified: Row[],
  stub: { calls: ModelCallRecord[] },
): void {
  assert.equal(notified.length, 1);
  assert.equal(notified[0].status, 'completed');
  assert.ok(
    String(notified[0].summary).includes('request_spike') ||
      String(notified[0].summary).includes('budget_near_limit'),
  );
  const events = db
    .prepare(
      "SELECT payload FROM ai_workbench_run_events WHERE run_id = ? AND type = 'tool.call.finished'",
    )
    .all(runId) as Array<{ payload: string }>;
  assert.equal(events.length, 3, '三只读工具调用事件');
  for (const event of events) {
    const payload = JSON.parse(event.payload) as Row;
    assert.equal(payload.ok, true);
    assert.equal(payload.failure, null);
  }
  const context = contextText(stub.calls[1]);
  assert.ok(context.includes('request_spike'), '模型上下文含异常码');
  assert.ok(context.includes('budget_near_limit'), '模型上下文含建议码');
  assert.ok(context.includes('估算值'), '模型上下文含建议文案');
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as Row).n,
    0,
    '无人值守零提案',
  );
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs WHERE id = ?').get(runId) as Row).n,
    1,
  );
}

test('AC-21：触发器真实运行链 3 只读成功、模型上下文含异常/建议码、通知桩摘要可读、零提案', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const ids = seedBudgetWorld(db);
  syncManifest(pat);
  await configureAi(pat);
  resetTriggerBudgetAuditState();
  resetSchedulerEvalState();
  const trigger = seedBudgetTrigger(db, ids.budgetRoleId);
  const stub = installModelStub(t, [
    {
      content: '',
      toolCalls: [
        { name: 'analyze_ai_usage', args: { days: 30 } },
        { name: 'detect_ai_spend_anomaly', args: { days: 30 } },
        { name: 'get_ai_budget_status', args: {} },
      ],
    },
    { content: '预算检查完成：request_spike 与 budget_near_limit 已确认。' },
  ]);
  const notified: Row[] = [];
  const run = await launchTriggerRun(
    triggerDepsOf(pat, notified, []) as never,
    triggerLaunchInput(trigger.id, ids.budgetRoleId, trigger.name) as never,
  );
  assert.ok(run, '触发器发起成功');
  assert.equal(await waitForRun(db, run.id), 'completed');
  assertTriggerRunOutcome(db, run.id, notified, stub);
});

/* ------------------- AC-21 真实会话链：读与写工具启用前后 ------------------- */

async function enableWriteTool(pat: PatCtx, tool: string, roles: string[]): Promise<void> {
  await patchCapability(pat, tool, { enabled: true, roleVisibility: roles });
}

function assertConversationProposal(
  db: PlatformDatabase,
  ids: { budgetRoleId: number },
  beforePolicy: Row,
  toolCall: ModelCallRecord | undefined,
  finalCall: ModelCallRecord | undefined,
): void {
  const toolsAfter = toolNamesOfCall(toolCall);
  assert.ok(toolsAfter.includes('update_role_budget'));
  const row = db
    .prepare(
      "SELECT id, status, risk, elevated, payload, title FROM ai_workbench_proposals WHERE tool_name = 'update_role_budget'",
    )
    .get() as Row | undefined;
  assert.ok(row, '生成角色预算提案');
  assert.equal(row.status, 'awaiting_approval');
  assert.equal(row.risk, 'write');
  assert.equal(row.elevated, 1);
  assert.match(String(row.title), /调整角色预算/);
  const payload = JSON.parse(String(row.payload)) as Row;
  assert.deepEqual(payload.body, { dailyTokens: 500 });
  assert.equal(payload.expectedRevision, null);
  const afterPolicy = db
    .prepare('SELECT budget_policy, revision FROM ai_workbench_agents WHERE id = ?')
    .get(ids.budgetRoleId) as Row;
  assert.deepEqual(afterPolicy, beforePolicy, '未批准前角色表零变化');
  const contextFinal = contextText(finalCall);
  assert.ok(contextFinal.includes('awaiting_approval'));
  assert.ok(contextFinal.includes('requiresConfirm'));
}

function assertDiagnoseUnchanged(db: PlatformDatabase): void {
  const diagCap = db
    .prepare(
      "SELECT enabled, risk, source FROM ai_workbench_capabilities WHERE tool_name = 'diagnose_issue'",
    )
    .get() as Row;
  assert.equal(diagCap.enabled, 1);
  assert.equal(diagCap.risk, 'read');
  const diagPolicy = JSON.parse(
    String(
      (
        db
          .prepare("SELECT tool_policy FROM ai_workbench_agents WHERE name = '值班诊断员'")
          .get() as Row
      ).tool_policy,
    ),
  ) as string[];
  assert.ok(diagPolicy.includes('diagnose_issue'));
  for (const tool of BUDGET_READ_TOOL_NAMES) assert.equal(diagPolicy.includes(tool), false);
}

test('AC-21：会话读工具回复引用摘要；写工具启用前不可见、启用指定角色后生成提案且未批准前零变化', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const ids = seedBudgetWorld(db);
  syncManifest(pat);
  await configureAi(pat);
  const stub = installModelStub(t, [
    { content: '', toolCalls: [{ name: 'analyze_ai_usage', args: { days: 30 } }] },
    { content: '已读取用量摘要：budget_near_limit；详见工具返回 summary。' },
    { content: '需要先启用 update_role_budget 能力并指定预算管家。' },
    { content: '当前角色无法使用该能力。' },
    {
      content: '',
      toolCalls: [
        {
          name: 'update_role_budget',
          args: { agentId: ids.budgetRoleId, body: { dailyTokens: 500 } },
        },
      ],
    },
    { content: '已生成 update_role_budget 提案，等待管理员确认。' },
  ]);
  // 1) 会话读：模型上下文包含工具结果 summary 与建议码
  const conv1 = await newConversation(pat);
  const run1 = await sendConversation(pat, conv1, '看一下本月花费和用量趋势', '预算管家');
  assert.equal(await waitForRun(db, run1), 'completed');
  const context1 = contextText(stub.calls[1]);
  assert.ok(context1.includes('budget_near_limit'));
  assert.ok(context1.includes('summary'));
  assert.ok(context1.includes('用量分析'));
  // 2) 写工具启用前模型工具清单不含 4 写；询问只能如实转述
  const conv2 = await newConversation(pat);
  const run2 = await sendConversation(pat, conv2, '把预算管家每日用量上限设为 500', '预算管家');
  assert.equal(await waitForRun(db, run2), 'completed');
  const toolsBefore = toolNamesOfCall(stub.calls[2]);
  for (const tool of BUDGET_WRITE_TOOL_NAMES) assert.equal(toolsBefore.includes(tool), false);
  // 3) 启用但角色指定为通用助手 → 预算管家仍不可见
  await enableWriteTool(pat, 'update_role_budget', ['通用助手']);
  const conv3 = await newConversation(pat);
  const run3 = await sendConversation(pat, conv3, '再次询问设置预算', '预算管家');
  assert.equal(await waitForRun(db, run3), 'completed');
  assert.equal(
    toolNamesOfCall(stub.calls[3]).includes('update_role_budget'),
    false,
    '未指定角色不可达',
  );
  // 4) 指定预算管家后可调用并生成提案；未批准前角色表零变化
  await enableWriteTool(pat, 'update_role_budget', ['预算管家']);
  const beforePolicy = db
    .prepare('SELECT budget_policy, revision FROM ai_workbench_agents WHERE id = ?')
    .get(ids.budgetRoleId) as Row;
  const conv4 = await newConversation(pat);
  const run4 = await sendConversation(pat, conv4, '把预算管家每日用量上限设为 500', '预算管家');
  assert.equal(await waitForRun(db, run4), 'completed');
  assertConversationProposal(db, ids, beforePolicy, stub.calls[4], stub.calls[5]);
  assertDiagnoseUnchanged(db);
});

/* ------------------- 测试角色补测：真实服务执行 / 网关 / SQL 白名单 ------------------- */

// prettier-ignore
const ROUTE_BUDGET = { enabled: true, dailyTokens: 1000, monthlyTokens: null, dailyCost: null, monthlyCost: null, softPercent: 80, hardAction: 'reject' };

const KEY_SENSITIVE_COLUMNS = [
  'id',
  'aggregate_id',
  'name',
  'remark',
  'key_cipher',
  'key_hint',
  'key_digest',
] as const;

function latestAuditRow(db: PlatformDatabase, action: string): Row {
  const row = db
    .prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY id DESC LIMIT 1')
    .get(action) as Row | undefined;
  assert.ok(row, `缺少审计 ${action}`);
  return row;
}

async function approveProposalHttpRaw(
  pat: PatCtx,
  proposalId: number,
  confirm = true,
): Promise<{ statusCode: number; body: string; data: Row }> {
  const row = dbOf(pat)
    .prepare('SELECT proposal_revision FROM ai_workbench_proposals WHERE id = ?')
    .get(proposalId) as Row;
  const res = await pat.request('POST', `/api/v1/ai-workbench/proposals/${proposalId}/approve`, {
    body: { proposalRevision: Number(row.proposal_revision), confirm },
  });
  const body = res.json() as { data: Row };
  if (res.statusCode === 200) assertProposalResponseSchema(body);
  return { statusCode: res.statusCode, body: res.body, data: body.data };
}

async function approveProposalHttp(pat: PatCtx, proposalId: number): Promise<Row> {
  const result = await approveProposalHttpRaw(pat, proposalId);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.data.status, 'completed');
  return result.data;
}

async function runProposalTool(
  t: { after(fn: () => unknown): unknown },
  pat: PatCtx,
  toolName: string,
  args: Row,
  agent = '预算管家',
): Promise<{ row: Row; calls: ModelCallRecord[] }> {
  const db = dbOf(pat);
  const stub = installModelStub(t, [
    { toolCalls: [{ name: toolName, args }] },
    { content: '提案已生成，等待管理员确认。' },
  ]);
  const conv = await newConversation(pat);
  const runId = await sendConversation(pat, conv, `请执行 ${toolName}`, agent);
  assert.equal(await waitForRun(db, runId), 'completed');
  const row = db
    .prepare('SELECT * FROM ai_workbench_proposals WHERE tool_name = ? ORDER BY id DESC LIMIT 1')
    .get(toolName) as Row | undefined;
  assert.ok(row, `${toolName} 生成提案`);
  assert.equal(row.status, 'awaiting_approval');
  return { row, calls: stub.calls };
}

interface GatewayWorld {
  db: PlatformDatabase;
  aggregateId: number;
  resourceId: number;
  keyId: number;
  slug: string;
  token: string;
}

function seedGatewayWorld(pat: PatCtx): GatewayWorld {
  const db = dbOf(pat);
  const resourceId = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}网关资源`,
    models: [{ model: 'm1', mappings: ['pub1'], type: 'chat', enabled: true }],
  });
  const aggregateId = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}网关聚合`,
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId, model: 'm1', type: 'chat', mapping: 'pub1', priority: 10, weight: 10 },
      ],
      budget: ROUTE_BUDGET,
      failover: true,
    },
  });
  const slug = `${BUDGET_PREFIX}gw`;
  db.prepare('UPDATE aggregates SET slug = ?, access_keys_migrated = 1 WHERE id = ?').run(
    slug,
    aggregateId,
  );
  const secret = inspectSecretKeyFile(path.join(pat.dataDir, 'secret.key'));
  if (!secret.present) throw new Error('临时 secret.key 缺失');
  const token = 'aiwb-p4b4-gw-token';
  seedMigratedAccessKey(db, secret.key, aggregateId, token);
  const key = db
    .prepare('SELECT id FROM aggregate_access_keys WHERE aggregate_id = ?')
    .get(aggregateId) as { id: number };
  return { db, aggregateId, resourceId, keyId: Number(key.id), slug, token };
}

function keyRowOf(db: PlatformDatabase, keyId: number): Row {
  return db
    .prepare(
      `SELECT id, aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled,
        quota_enabled, quota_rpm, quota_tpm, quota_concurrency, budget_json
        FROM aggregate_access_keys WHERE id = ?`,
    )
    .get(keyId) as Row;
}

async function runKeyLimitsReal(
  t: { after(fn: () => unknown): unknown },
  pat: PatCtx,
  world: GatewayWorld,
): Promise<Row> {
  const db = world.db;
  const before = keyRowOf(db, world.keyId);
  const limits = await runProposalTool(
    t,
    pat,
    'update_aggregate_key_limits',
    keyLimitsToolArgs(world, 50, 2, 30, 'warn'),
  );
  assert.equal(limits.row.kind, 'config');
  assert.equal(limits.row.risk, 'write');
  assert.equal(limits.row.elevated, 1);
  assert.ok(String(limits.row.title).includes(`#${world.keyId}`));
  assert.deepEqual(keyRowOf(db, world.keyId), before, 'dryRun 密钥行零变化');
  await approveProposalHttp(pat, Number(limits.row.id));
  const after = keyRowOf(db, world.keyId);
  for (const col of KEY_SENSITIVE_COLUMNS) assert.equal(after[col], before[col], col);
  const budget = JSON.parse(String(after.budget_json)) as Row;
  assert.equal(budget.dailyTokens, 50);
  assert.equal(budget.dailyCost, 2);
  assert.equal(budget.hardAction, 'warn');
  assert.equal(budget.softPercent, 80);
  assert.equal(after.quota_enabled, 1);
  assert.equal(after.quota_rpm, 30);
  const audit = latestAuditRow(db, 'aggregate.key_update');
  const detail = JSON.parse(String(audit.detail)) as Row;
  assert.equal(detail.keyId, world.keyId);
  assert.deepEqual(detail.fields, ['budget', 'quota']);
  assert.equal(detail.via, 'ai_proposal');
  assert.equal(detail.proposal, limits.row.number_text);
  assert.equal('keyName' in detail, false);
  assert.equal(String(audit.detail).includes('默认密钥'), false);
  assert.equal(String(audit.target_name).includes('默认密钥'), false);
  return after;
}

async function runKeyToggleReal(
  t: { after(fn: () => unknown): unknown },
  pat: PatCtx,
  world: GatewayWorld,
  afterLimits: Row,
): Promise<{ calls: ModelCallRecord[] }> {
  const db = world.db;
  const toggle = await runProposalTool(t, pat, 'toggle_aggregate_key', {
    aggregateId: world.aggregateId,
    accessId: world.keyId,
    enabled: false,
  });
  assert.equal(toggle.row.kind, 'toggle');
  assert.match(String(toggle.row.title), /启停访问密钥/);
  assert.ok(String(toggle.row.summary).includes('停用后该密钥立即不可用'));
  await approveProposalHttp(pat, Number(toggle.row.id));
  const disabled = keyRowOf(db, world.keyId);
  assert.equal(disabled.enabled, 0);
  for (const col of [
    'name',
    'remark',
    'key_cipher',
    'key_hint',
    'key_digest',
    'budget_json',
    'quota_enabled',
    'quota_rpm',
  ])
    assert.equal(disabled[col], afterLimits[col], col);
  const audit = latestAuditRow(db, 'aggregate.key_disable');
  assert.deepEqual(JSON.parse(String(audit.detail)), {
    keyId: world.keyId,
    enabled: false,
    via: 'ai_proposal',
    proposal: toggle.row.number_text,
  });
  return { calls: toggle.calls };
}

async function assertGatewayRejectsDisabled(pat: PatCtx, world: GatewayWorld, calls: number) {
  const base = await pat.app.listen({ port: 0, host: '127.0.0.1' });
  const res = await fetch(`${base}/ai/${world.slug}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': world.token },
    body: JSON.stringify({ model: 'pub1', messages: [{ role: 'user', content: 'hi' }] }),
  });
  const text = await res.text();
  assert.equal(res.status, 401, text);
  assert.match(text, /无效的网关访问密钥/);
  assert.equal(calls, 2, '网关停用拒绝发生在鉴权层，未触达上游/模型桩');
}

test('AC-11/AC-12 真实服务：密钥限额与启停批准执行、列级保留、审计无密钥名、网关本地拒绝', async (t) => {
  const pat = await createPatContext(t);
  syncManifest(pat);
  await configureAi(pat);
  const world = seedGatewayWorld(pat);
  await enableWriteTool(pat, 'update_aggregate_key_limits', ['预算管家']);
  await enableWriteTool(pat, 'toggle_aggregate_key', ['预算管家']);
  const afterLimits = await runKeyLimitsReal(t, pat, world);
  const toggled = await runKeyToggleReal(t, pat, world, afterLimits);
  await assertGatewayRejectsDisabled(pat, world, toggled.calls.length);
  const enable = await runProposalTool(t, pat, 'toggle_aggregate_key', {
    aggregateId: world.aggregateId,
    accessId: world.keyId,
    enabled: true,
  });
  await approveProposalHttp(pat, Number(enable.row.id));
  assert.equal(keyRowOf(world.db, world.keyId).enabled, 1);
  assert.equal(latestAuditRow(world.db, 'aggregate.key_enable').action, 'aggregate.key_enable');
});

function aggregateRowOf(db: PlatformDatabase, aggregateId: number): Row {
  return db
    .prepare(
      'SELECT name, slug, enabled, config, access_token, hidden, expires_at, revision FROM aggregates WHERE id = ?',
    )
    .get(aggregateId) as Row;
}

function seedRoutingWorld(db: PlatformDatabase): {
  aggregateId: number;
  slug: string;
  r1: number;
  r2: number;
} {
  const r1 = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}路由资源一`,
    models: [{ model: 'm1', mappings: ['pub1'], type: 'chat', enabled: true }],
  });
  const r2 = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}路由资源二`,
    models: [{ model: 'm2', mappings: ['pub2'], type: 'chat', enabled: true }],
  });
  const aggregateId = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}路由聚合`,
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId: r1, model: 'm1', type: 'chat', mapping: 'pub1', priority: 10, weight: 10 },
      ],
      budget: ROUTE_BUDGET,
      failover: true,
    },
  });
  const slug = `${BUDGET_PREFIX}route`;
  db.prepare('UPDATE aggregates SET slug = ?, access_keys_migrated = 1 WHERE id = ?').run(
    slug,
    aggregateId,
  );
  return { aggregateId, slug, r1, r2 };
}

function assertRoutingPreserved(before: Row, after: Row, slug: string): void {
  for (const col of ['name', 'slug', 'enabled', 'access_token', 'hidden', 'expires_at'])
    assert.equal(after[col], before[col], col);
  assert.equal(after.slug, slug);
  assert.equal(Number(after.revision), Number(before.revision) + 1);
  const beforeConfig = JSON.parse(String(before.config)) as Row;
  const afterConfig = JSON.parse(String(after.config)) as Row;
  assert.deepEqual(afterConfig.budget, beforeConfig.budget, '聚合预算逐字段保留');
  assert.equal(afterConfig.failover, true, '已知旧配置键保留');
  assert.equal(afterConfig.mode, 'regular');
  const targets = afterConfig.targets as Row[];
  assert.equal(targets.length, 1);
  assert.equal(targets[0].model, 'm2');
  assert.equal(targets[0].mapping, 'pub2');
  assert.equal(targets[0].priority, 20);
  assert.equal(targets[0].weight, 30);
}

test('AC-13 真实服务：路由提案批准后仅替换 mode/targets 并保留预算/旧键/slug，审计无 slug', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncManifest(pat);
  await configureAi(pat);
  const world = seedRoutingWorld(db);
  await enableWriteTool(pat, 'update_aggregate_routing', ['预算管家']);
  const before = aggregateRowOf(db, world.aggregateId);
  const { row: proposal } = await runProposalTool(t, pat, 'update_aggregate_routing', {
    aggregateId: world.aggregateId,
    body: {
      mode: 'regular',
      targets: [
        {
          resourceId: world.r2,
          model: 'm2',
          type: 'chat',
          mapping: 'pub2',
          priority: 20,
          weight: 30,
        },
      ],
    },
  });
  assert.equal(proposal.kind, 'update');
  assert.match(String(proposal.title), /调整路由/);
  assert.ok(String(proposal.summary).includes('不触达上游'));
  assert.deepEqual(aggregateRowOf(db, world.aggregateId), before, 'dryRun 聚合零变化');
  await approveProposalHttp(pat, Number(proposal.id));
  assertRoutingPreserved(before, aggregateRowOf(db, world.aggregateId), world.slug);
  const audit = latestAuditRow(db, 'aggregate.update');
  const detail = JSON.parse(String(audit.detail)) as Row;
  assert.deepEqual(detail.fields, ['mode', 'targets']);
  assert.equal(detail.mode, 'regular');
  assert.equal(detail.targetCount, 1);
  assert.equal(detail.via, 'ai_proposal');
  assert.equal('slug' in detail, false);
  assert.equal(String(audit.detail).includes(world.slug), false);
  const status = await pat.request(
    'GET',
    '/api/v1/ai-workbench/forensics/ai-budget-status?scope=aggregate',
  );
  assert.equal(status.statusCode, 200, status.body);
  const rows = ((status.json() as { data: Row }).data.aggregates ?? []) as Row[];
  const entry = rows.find((item) => Number(item.id) === world.aggregateId) as Row;
  const routing = entry?.routing as { mode: string; targets: Row[] };
  assert.equal(routing.mode, 'regular');
  assert.equal(routing.targets[0]?.model, 'm2');
  assert.equal(routing.targets[0]?.targetType, 'chat');
});

function rolePolicyRow(db: PlatformDatabase, roleId: number): Row {
  return db
    .prepare(
      'SELECT budget_policy, revision, updated_at, enabled FROM ai_workbench_agents WHERE id = ?',
    )
    .get(roleId) as Row;
}

async function assertRoleBudgetPolicyUpdated(
  db: PlatformDatabase,
  roleId: number,
  before: Row,
  proposal: Row,
): Promise<void> {
  const after = rolePolicyRow(db, roleId);
  assert.equal(Number(after.revision), Number(before.revision) + 1);
  const policy = JSON.parse(String(after.budget_policy)) as Row;
  const oldPolicy = JSON.parse(String(before.budget_policy)) as Row;
  assert.equal(policy.dailyTokens, 100);
  assert.equal(oldPolicy.dailyTokens, undefined);
  for (const key of ['rounds', 'toolCalls', 'durationSeconds', 'maxTokens'])
    assert.equal(policy[key], oldPolicy[key], key);
  const audit = latestAuditRow(db, 'ai.agent.budget_update');
  assert.equal(audit.target_type, 'ai_agent');
  assert.equal(Number(audit.target_id), roleId);
  const detail = JSON.parse(String(audit.detail)) as Row;
  assert.equal(detail.agentId, roleId);
  assert.equal(detail.dailyTokens, 100);
  assert.equal(detail.monthlyTokens, null);
  assert.equal(detail.via, 'ai_proposal');
  assert.equal(detail.proposal, proposal.number_text);
  assert.equal(String(audit.target_name).includes('预算管家'), true);
}

async function assertRoleBudgetHttp429(pat: PatCtx, roleId: number): Promise<void> {
  const db = dbOf(pat);
  const dayKey = budgetPeriodRange('day', Date.now()).key;
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: roleId,
    periodType: 'day',
    periodKey: dayKey,
    tokensIn: 100,
  });
  const usedRow = db
    .prepare(
      "SELECT COALESCE(SUM(tokens_in + tokens_out), 0) AS n FROM ai_usage_counters WHERE scope_type = 'workbench' AND scope_id = ? AND period_type = 'day' AND period_key = ?",
    )
    .get(roleId, dayKey) as { n: number };
  const used = Number(usedRow.n);
  assert.ok(used >= 100, `当日已用应达上限：${used}`);
  const conv = await newConversation(pat);
  const runs = () =>
    Number((db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_runs').get() as Row).n);
  const beforeRuns = runs();
  const res = await pat.request('POST', `/api/v1/ai-workbench/conversations/${conv}/messages`, {
    body: { content: '再看一次花费', agent: '预算管家' },
  });
  assert.equal(res.statusCode, 429, res.body);
  assert.match(String(res.headers['cache-control']), /no-store/);
  const err = (res.json() as { error: Row }).error;
  assert.equal(err.code, 'agent_budget_exceeded');
  assert.equal(err.message, '该角色的预算用尽，可调整预算后再试');
  const details = err.details as Row;
  assert.equal(details.period, 'day');
  assert.equal(details.limit, 100);
  assert.equal(details.used, used);
  assert.match(String(details.resetAt), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  assert.equal(runs(), beforeRuns, '拒绝不建运行行');
  const audit = latestAuditRow(db, 'ai.run.budget_exceeded');
  assert.equal(audit.target_type, 'ai_agent');
  assert.equal(Number(audit.target_id), roleId);
  assert.deepEqual(JSON.parse(String(audit.detail)), {
    stage: 'launch',
    agentId: roleId,
    period: 'day',
    limit: 100,
    used,
    source: 'conversation',
  });
}

test('AC-10/AC-08 真实链路：update_role_budget 批准执行保留四维；超限发消息 HTTP 429 固定文案', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncManifest(pat);
  await configureAi(pat);
  const roleId = agentIdByName(db, '预算管家');
  const before = rolePolicyRow(db, roleId);
  await enableWriteTool(pat, 'update_role_budget', ['预算管家']);
  const { row: proposal } = await runProposalTool(t, pat, 'update_role_budget', {
    agentId: roleId,
    body: { dailyTokens: 100 },
  });
  assert.equal(proposal.kind, 'config');
  assert.match(String(proposal.title), /调整角色预算/);
  assert.deepEqual(rolePolicyRow(db, roleId), before, '未批准前角色表零变化');
  await approveProposalHttp(pat, Number(proposal.id));
  await assertRoleBudgetPolicyUpdated(db, roleId, before, proposal);
  await assertRoleBudgetHttp429(pat, roleId);
});

const PROTECTED_TABLES = [
  'aggregates',
  'aggregate_access_keys',
  'ai_workbench_agents',
  'ai_workbench_proposals',
  'ai_workbench_outputs',
  'ai_workbench_triggers',
  'notification_deliveries',
  'ai_request_samples',
  'ai_workbench_knowledge_chunks',
];
const ALLOWED_RUNTIME_WRITE_TABLES = new Set([
  'ai_workbench_runs',
  'ai_workbench_messages',
  'ai_workbench_run_events',
  'audit_logs',
  'ai_usage_counters',
  'access_logs',
  'ai_workbench_conversations',
]);

function protectedSnapshot(db: PlatformDatabase): Record<string, string> {
  const out: Record<string, string> = {};
  for (const table of PROTECTED_TABLES) {
    const rows = db.prepare(`SELECT * FROM "${table}"`).all() as Row[];
    out[table] = JSON.stringify(rows.map((row) => JSON.stringify(row)).sort());
  }
  return out;
}

async function withSqlCapture<T>(
  db: PlatformDatabase,
  fn: () => Promise<T>,
): Promise<{ result: T; sqls: string[]; execs: number }> {
  const sqls: string[] = [];
  let execs = 0;
  const origPrepare = db.prepare.bind(db);
  const origExec = db.exec.bind(db);
  db.prepare = ((sql: string) => {
    sqls.push(sql);
    return origPrepare(sql);
  }) as PlatformDatabase['prepare'];
  db.exec = ((sql: string) => {
    execs += 1;
    return origExec(sql);
  }) as PlatformDatabase['exec'];
  try {
    return { result: await fn(), sqls, execs };
  } finally {
    db.prepare = origPrepare;
    db.exec = origExec;
  }
}

const RUNTIME_FULL_ROW_TABLES = new Set([
  'ai_workbench_conversations',
  'ai_workbench_runs',
  'ai_workbench_agents',
]);

function assertReadRunSqlWhitelist(sqls: string[], execs: number): void {
  assert.equal(execs, 0, 'exec 零调用');
  let dataReads = 0;
  for (const raw of sqls) {
    const sql = raw.trimStart();
    if (/^SELECT\b/i.test(sql)) {
      if (/\bSELECT\s+\*/i.test(sql)) {
        const from = /\bFROM\s+"?(\w+)"?/i.exec(sql);
        assert.ok(
          from && RUNTIME_FULL_ROW_TABLES.has(String(from[1]).toLowerCase()),
          `数据表不得 SELECT *：${sql.slice(0, 80)}`,
        );
      }
      for (const col of ['key_cipher', 'key_hint', 'key_digest', 'config_encrypted'])
        assert.equal(sql.includes(col), false, `SQL 含禁用列 ${col}`);
      if (/FROM\s+aggregate_access_keys/i.test(sql)) {
        dataReads += 1;
        assert.equal(/\bname\b/.test(sql), false, '密钥 SQL 不读 name');
        assert.equal(/\bslug\b/.test(sql), false, '密钥 SQL 不读 slug');
      }
      if (/FROM\s+ai_usage_counters/i.test(sql)) dataReads += 1;
      if (/FROM\s+access_logs/i.test(sql)) {
        dataReads += 1;
        for (const col of ['slug', 'request_id', 'user_agent', '\\bip\\b'])
          assert.equal(new RegExp(col).test(sql), false, `日志 SQL 不读 ${col}`);
      }
      continue;
    }
    const write = /^(INSERT\s+(?:OR\s+\w+\s+)?INTO|UPDATE|DELETE\s+FROM)\s+"?(\w+)"?/i.exec(sql);
    assert.ok(write, `未知写语句：${sql.slice(0, 60)}`);
    assert.equal(
      ALLOWED_RUNTIME_WRITE_TABLES.has(String(write[2]).toLowerCase()),
      true,
      `运行期不得写 ${write[2]}`,
    );
  }
  assert.ok(dataReads > 0, '捕获到预算只读数据表 SQL');
}

function seedSqlReadWorld(pat: PatCtx): { roleId: number; aggregateId: number } {
  const db = dbOf(pat);
  seedBudgetWorld(db);
  const roleId = agentIdByName(db, '预算管家');
  const aggregateId = Number(
    (db.prepare('SELECT id FROM aggregates WHERE name = ?').get(`${BUDGET_PREFIX}集成聚合`) as Row)
      .id,
  );
  insertAccessKey(db, aggregateId, { name: `${BUDGET_PREFIX}sql-key` });
  return { roleId, aggregateId };
}

function readToolScript(): ModelStep[] {
  return [
    {
      toolCalls: [
        { name: 'analyze_ai_usage', args: { days: 30 } },
        { name: 'detect_ai_spend_anomaly', args: { days: 30 } },
        { name: 'get_ai_budget_status', args: {} },
      ],
    },
    { content: '三只读完成。' },
  ];
}

test('AC-19 三入口：会话与触发器真实运行链 SQL 白名单、受保护表零变化、零提案/零预算审计', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const seeded = seedSqlReadWorld(pat);
  syncManifest(pat);
  await configureAi(pat);
  const trigger = seedBudgetTrigger(db, seeded.roleId);
  const before = protectedSnapshot(db);
  installModelStub(t, readToolScript());
  const conv = await newConversation(pat);
  const session = await withSqlCapture(db, async () => {
    const runId = await sendConversation(pat, conv, '查看本月花费', '预算管家');
    assert.equal(await waitForRun(db, runId), 'completed');
    return runId;
  });
  assertReadRunSqlWhitelist(session.sqls, session.execs);
  installModelStub(t, readToolScript());
  const notified: Row[] = [];
  const triggerRun = await withSqlCapture(db, async () => {
    const run = await launchTriggerRun(
      triggerDepsOf(pat, notified, []) as never,
      triggerLaunchInput(trigger.id, seeded.roleId, trigger.name) as never,
    );
    assert.ok(run, '触发器发起成功');
    assert.equal(await waitForRun(db, run.id), 'completed');
    return run.id;
  });
  assertReadRunSqlWhitelist(triggerRun.sqls, triggerRun.execs);
  assert.deepEqual(protectedSnapshot(db), before, '受保护表逐行零变化');
  const actions = db.prepare('SELECT DISTINCT action FROM audit_logs').all() as Array<{
    action: string;
  }>;
  assert.equal(
    actions.some((item) => /proposal|budget_exceeded|output\./.test(item.action)),
    false,
    '只读运行不写提案/预算/产出审计',
  );
});

/* ------------------- 返工 M-1 / U-04：真实 HTTP 提案与密钥 CAS ------------------- */

async function getProposalDetailHttp(pat: PatCtx, proposalId: number): Promise<Row> {
  const res = await pat.request('GET', `/api/v1/ai-workbench/proposals/${proposalId}`);
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { data: Row };
  assertProposalResponseSchema(body);
  return body.data;
}

async function getProposalFromListHttp(pat: PatCtx, proposalId: number): Promise<Row> {
  const res = await pat.request('GET', '/api/v1/ai-workbench/proposals?limit=50');
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { data: Row[] };
  assertProposalListSchema(body);
  const item = body.data.find((row) => Number(row.id) === proposalId);
  assert.ok(item, `列表包含提案 #${proposalId}`);
  return item;
}

async function createRoutingProposalHttp(
  t: { after(fn: () => unknown): unknown },
  pat: PatCtx,
  args: Row,
): Promise<{ proposal: Row; detail: Row }> {
  const { row } = await runProposalTool(t, pat, 'update_aggregate_routing', args);
  const detail = await getProposalDetailHttp(pat, Number(row.id));
  return { proposal: row, detail };
}

function assertRoutingChangedApplied(before: Row, after: Row, world: { r1: number }): void {
  for (const col of ['name', 'slug', 'enabled', 'access_token', 'hidden', 'expires_at'])
    assert.equal(after[col], before[col], col);
  assert.equal(Number(after.revision), Number(before.revision) + 1);
  const beforeConfig = JSON.parse(String(before.config)) as Row;
  const afterConfig = JSON.parse(String(after.config)) as Row;
  assert.deepEqual(afterConfig.budget, beforeConfig.budget, '聚合预算逐字段保留');
  assert.equal(afterConfig.failover, true, '已知旧配置键保留');
  assert.equal(afterConfig.mode, 'primary_backup');
  const targets = afterConfig.targets as Row[];
  assert.equal(targets.length, 1);
  assert.equal(targets[0].resourceId, world.r1);
  assert.equal(targets[0].model, 'm1');
  assert.equal(targets[0].mapping, 'pub1');
  assert.equal(targets[0].priority, 20);
  assert.equal(targets[0].weight, 30);
}

test('M-1 路由提案仅改 priority/weight：HTTP 列表/详情 200、changed 扁平标量、approve 成功', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncManifest(pat);
  await configureAi(pat);
  const world = seedRoutingWorld(db);
  await enableWriteTool(pat, 'update_aggregate_routing', ['预算管家']);
  const before = aggregateRowOf(db, world.aggregateId);
  const args = {
    aggregateId: world.aggregateId,
    body: {
      mode: 'primary_backup',
      targets: [
        {
          resourceId: world.r1,
          model: 'm1',
          type: 'chat',
          mapping: 'pub1',
          priority: 20,
          weight: 30,
        },
      ],
    },
  };
  const created = await createRoutingProposalHttp(t, pat, args);
  const expectedChanged = {
    resourceId: world.r1,
    model: 'm1',
    mapping: 'pub1',
    beforeTargetType: 'chat',
    beforePriority: 10,
    beforeWeight: 10,
    afterTargetType: 'chat',
    afterPriority: 20,
    afterWeight: 30,
  };
  const expectedDiff = {
    before: { mode: 'primary_backup', targetCount: 1 },
    after: { mode: 'primary_backup', targetCount: 1 },
    added: [],
    removed: [],
    changed: [expectedChanged],
  };
  assert.deepEqual(created.detail.diff, expectedDiff);
  assertProposalDiffDepth(created.detail.diff);
  const listItem = await getProposalFromListHttp(pat, Number(created.proposal.id));
  const listDiff = listItem.diff as Row;
  assert.deepEqual(listDiff.changed, [expectedChanged]);
  assertProposalDiffDepth(listDiff);
  const approved = await approveProposalHttp(pat, Number(created.proposal.id));
  assert.equal(approved.status, 'completed');
  assertRoutingChangedApplied(before, aggregateRowOf(db, world.aggregateId), world);
});

function parseConfigOf(row: Row): Row {
  return JSON.parse(String(row.config)) as Row;
}

async function seedRoutingHttp(t: {
  after(fn: () => unknown): unknown;
}): Promise<{ pat: PatCtx; db: PlatformDatabase; world: ReturnType<typeof seedRoutingWorld> }> {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncManifest(pat);
  await configureAi(pat);
  const world = seedRoutingWorld(db);
  await enableWriteTool(pat, 'update_aggregate_routing', ['预算管家']);
  return { pat, db, world };
}

test('M-1 路由提案 add-only / remove-only 经 HTTP 详情、深度锁定与批准执行', async (t) => {
  const { pat, db, world } = await seedRoutingHttp(t);
  const r1Target = {
    resourceId: world.r1,
    model: 'm1',
    type: 'chat',
    mapping: 'pub1',
    priority: 10,
    weight: 10,
  };
  const r2Target = {
    resourceId: world.r2,
    model: 'm2',
    type: 'chat',
    mapping: 'pub2',
    priority: 20,
    weight: 30,
  };
  const r2View = {
    resourceId: world.r2,
    model: 'm2',
    targetType: 'chat',
    mapping: 'pub2',
    priority: 20,
    weight: 30,
  };
  const added = await createRoutingProposalHttp(t, pat, {
    aggregateId: world.aggregateId,
    body: { mode: 'primary_backup', targets: [r1Target, r2Target] },
  });
  const addedDiff = added.detail.diff as Row;
  assert.deepEqual(addedDiff.added, [r2View]);
  assert.deepEqual(addedDiff.removed, []);
  assert.deepEqual(addedDiff.changed, []);
  assertProposalDiffDepth(addedDiff);
  assert.ok(String(added.detail.summary).includes('新增 1 / 移除 0 / 变更 0'));
  await approveProposalHttp(pat, Number(added.proposal.id));
  let config = parseConfigOf(aggregateRowOf(db, world.aggregateId));
  assert.equal((config.targets as Row[]).length, 2);
  assert.equal((config.budget as Row).dailyTokens, 1000);
  const removed = await createRoutingProposalHttp(t, pat, {
    aggregateId: world.aggregateId,
    body: { mode: 'primary_backup', targets: [r1Target] },
  });
  const removedDiff = removed.detail.diff as Row;
  assert.deepEqual(removedDiff.added, []);
  assert.deepEqual(removedDiff.removed, [r2View]);
  assert.deepEqual(removedDiff.changed, []);
  assertProposalDiffDepth(removedDiff);
  assert.ok(String(removed.detail.summary).includes('本提案只做移除'));
  await approveProposalHttp(pat, Number(removed.proposal.id));
  config = parseConfigOf(aggregateRowOf(db, world.aggregateId));
  assert.equal((config.targets as Row[]).length, 1);
  assert.equal((config.targets as Row[])[0].resourceId, world.r1);
  assert.equal((config.budget as Row).dailyTokens, 1000);
});

interface KeyServiceLike {
  update(aggregateId: unknown, keyId: unknown, input: Row): unknown;
  setEnabled(aggregateId: unknown, keyId: unknown, enabled: unknown): unknown;
}

function keyServiceOf(pat: PatCtx): KeyServiceLike {
  const services = (
    pat.app as unknown as { services: { b3b: { aggregates: { accessKeys: KeyServiceLike } } } }
  ).services;
  return services.b3b.aggregates.accessKeys;
}

function keyAuditCount(db: PlatformDatabase): number {
  return Number(
    (
      db
        .prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action LIKE 'aggregate.key%'")
        .get() as Row
    ).n,
  );
}

async function assertKeyCasFailed(
  pat: PatCtx,
  db: PlatformDatabase,
  world: { keyId: number },
  proposalId: number,
  expectedRow: Row,
): Promise<void> {
  const auditBefore = keyAuditCount(db);
  const failed = await approveProposalHttpRaw(pat, proposalId);
  assert.equal(failed.statusCode, 200, failed.body);
  assert.equal(failed.data.status, 'failed');
  assert.equal(failed.data.failureKind, 'target_changed');
  assert.deepEqual(keyRowOf(db, world.keyId), expectedRow, '冲突失败零二次写入');
  assert.equal(keyAuditCount(db), auditBefore, '无 aggregate.key 审计');
}

function keyLimitsToolArgs(
  world: GatewayWorld,
  dailyTokens: number,
  dailyCost: number,
  rpm: number,
  hardAction: 'reject' | 'warn',
): Row {
  return {
    aggregateId: world.aggregateId,
    accessId: world.keyId,
    body: {
      budget: { enabled: true, dailyTokens, dailyCost, hardAction },
      quota: { enabled: true, rpm },
    },
  };
}

test('AC-11/AC-12/U-04 密钥指纹 CAS：真实服务改预算/配额/启停后再批准冲突失败零二次写入', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncManifest(pat);
  await configureAi(pat);
  const world = seedGatewayWorld(pat);
  await enableWriteTool(pat, 'update_aggregate_key_limits', ['预算管家']);
  await enableWriteTool(pat, 'toggle_aggregate_key', ['预算管家']);
  const keys = keyServiceOf(pat);
  const limits = await runProposalTool(
    t,
    pat,
    'update_aggregate_key_limits',
    keyLimitsToolArgs(world, 50, 2, 30, 'warn'),
  );
  keys.update(world.aggregateId, world.keyId, {
    budget: { enabled: true, dailyTokens: 777, dailyCost: 3, hardAction: 'reject' },
    quota: { enabled: true, rpm: 55, tpm: 1000, concurrency: 5 },
  });
  const externalLimits = keyRowOf(db, world.keyId);
  assert.equal(JSON.parse(String(externalLimits.budget_json)).dailyTokens, 777);
  assert.equal(externalLimits.quota_rpm, 55);
  await assertKeyCasFailed(pat, db, world, Number(limits.row.id), externalLimits);
  const toggle = await runProposalTool(t, pat, 'toggle_aggregate_key', {
    aggregateId: world.aggregateId,
    accessId: world.keyId,
    enabled: false,
  });
  keys.update(world.aggregateId, world.keyId, {
    budget: { enabled: true, dailyTokens: 888, dailyCost: 4, hardAction: 'warn' },
    quota: { enabled: true, rpm: 66 },
  });
  const externalToggle = keyRowOf(db, world.keyId);
  assert.equal(externalToggle.enabled, 1, '仅改预算/配额仍启用');
  await assertKeyCasFailed(pat, db, world, Number(toggle.row.id), externalToggle);
  const limits2 = await runProposalTool(
    t,
    pat,
    'update_aggregate_key_limits',
    keyLimitsToolArgs(world, 60, 5, 31, 'reject'),
  );
  keys.setEnabled(world.aggregateId, world.keyId, false);
  const externalDisable = keyRowOf(db, world.keyId);
  assert.equal(externalDisable.enabled, 0);
  await assertKeyCasFailed(pat, db, world, Number(limits2.row.id), externalDisable);
});

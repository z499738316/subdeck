/*
 * 跨对象多步计划与整体确认（Phase 4 批 6，AC-07…AC-13）：
 * 真实 app + 真实写提案服务（临时 DATA_DIR，前缀 aiwb-p4b6-）；
 * 覆盖计划创建（原子、一次运行一个、删除类拒绝、引用封闭）、执行链引用解析与 target 回写、
 * 整体确认（逐步同一 approveOne、单飞锁、停点取消其后、审计一条）、HTTP 计划端点与鉴权。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import { PLAN_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/plan-write-schemas.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { selectAgentCapabilities } from '../src/modules/ai-workbench/runtime/conversations.js';
import { visibleToolNames } from '../src/modules/ai-workbench/runtime/agents.js';
import type { PlatformDatabase } from '../src/types/db.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';

type Row = Record<string, unknown>;
const PREFIX = 'aiwb-p4b6-plan-';
const ACTOR = { username: 'admin', ip: '192.0.2.1', requestId: 'req-plan' };

function dbOf(pat: Awaited<ReturnType<typeof createPatContext>>): PlatformDatabase {
  return pat.db as unknown as PlatformDatabase;
}

function httpErrorOf(error: unknown): { status?: number; code?: string } {
  const err = error as {
    statusCode?: number;
    status?: number;
    code?: string;
    extra?: { code?: string };
  };
  return { status: err.status ?? err.statusCode, code: err.extra?.code ?? err.code };
}

function serviceOf(pat: Awaited<ReturnType<typeof createPatContext>>): AiWorkbenchPort {
  const service = (pat.app.services as unknown as { aiWorkbench?: AiWorkbenchPort }).aiWorkbench;
  assert.ok(service);
  return service;
}

function syncAndEnable(
  db: PlatformDatabase,
  pat: Awaited<ReturnType<typeof createPatContext>>,
  tools: string[],
): void {
  syncCapabilitiesFromManifest({ entries: capabilityManifestEntries(pat.app.routeManifest), db });
  const stmt = db.prepare(
    'UPDATE ai_workbench_capabilities SET enabled = 1, stale = 0 WHERE tool_name = ?',
  );
  for (const tool of tools) stmt.run(tool);
}

function capabilityOf(
  db: PlatformDatabase,
  tool: string,
): {
  risk: 'write' | 'delete';
  elevated: number;
  schema_hash: string;
  method: string;
  path: string;
  operation_id: string;
} {
  const row = db
    .prepare(
      'SELECT risk, elevated, schema_hash, method, path, operation_id FROM ai_workbench_capabilities WHERE tool_name = ?',
    )
    .get(tool) as Row | undefined;
  assert.ok(row, `能力行 ${tool}`);
  return {
    risk: row.risk === 'delete' ? 'delete' : 'write',
    elevated: Number(row.elevated),
    schema_hash: String(row.schema_hash),
    method: String(row.method),
    path: String(row.path),
    operation_id: String(row.operation_id),
  };
}

function seedConversationRun(
  db: PlatformDatabase,
  options: { source?: 'conversation' | 'trigger'; status?: string } = {},
): { conversationId: number; runId: number } {
  const conv = db
    .prepare(
      'INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES (?, 0, 0)',
    )
    .run(`${PREFIX}会话`);
  const conversationId = Number(conv.lastInsertRowid);
  const run = db
    .prepare(
      `INSERT INTO ai_workbench_runs (conversation_id, source, status, input, title, created_at)
       VALUES (?, ?, ?, '目标', '计划运行', 0)`,
    )
    .run(conversationId, options.source ?? 'conversation', options.status ?? 'completed');
  return { conversationId, runId: Number(run.lastInsertRowid) };
}

function step(
  toolName: string,
  args: Record<string, unknown>,
  refs?: Record<string, unknown>,
): {
  toolName: string;
  argsJson: string;
  refsJson?: string;
} {
  return {
    toolName,
    argsJson: JSON.stringify(args),
    ...(refs === undefined ? {} : { refsJson: JSON.stringify(refs) }),
  };
}

function createPlan(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  runId: number,
  steps: unknown[],
  allowedTools: string[],
  seq = 1,
): Promise<{ plan: Row; steps: Array<{ stepNo: number; toolName: string; proposal: Row }> }> {
  return serviceOf(pat).createWriteProposal({
    toolName: 'propose_plan',
    capability: capabilityOf(dbOf(pat), 'propose_plan'),
    args: { body: { goal: '按顺序完成配置', steps } },
    runContext: { runId, actor: 'admin' },
    origin: { seq, objectTypes: [] },
    allowedTools,
  }) as Promise<{ plan: Row; steps: Array<{ stepNo: number; toolName: string; proposal: Row }> }>;
}

function proposalRow(db: PlatformDatabase, id: number): Row {
  const row = db
    .prepare(
      'SELECT id, number_text, tool_name, status, target_id, payload, origin, proposal_revision, summary FROM ai_workbench_proposals WHERE id = ?',
    )
    .get(id) as Row | undefined;
  assert.ok(row, `提案 ${id}`);
  return row;
}

const STATUS_EVENT_STEP = () =>
  step('create_status_event', {
    body: { title: `${PREFIX}事件`, scopeType: 'all', note: '计划步骤' },
  });
const OUTPUT_STEP = () =>
  step(
    'create_output',
    {
      body: {
        title: `${PREFIX}复盘产出`,
        type: 'postmortem',
        definition: { markdown: '复盘正文', sourceEventId: { $step: 1 } },
      },
    },
    { 'body.definition.sourceEventId': { $step: 1 } },
  );
const TRIGGER_STEP = () =>
  step('create_trigger', {
    body: {
      name: `${PREFIX}触发器`,
      type: 'cron',
      schedule: '0 8 * * *',
      promptTemplate: '第一行\n第二行',
    },
  });

async function setupThreeStepPlan(t: test.TestContext) {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const tools = [
    ...PLAN_WRITE_TOOL_NAMES,
    'create_status_event',
    'create_output',
    'create_trigger',
  ];
  syncAndEnable(db, pat, tools);
  const { conversationId, runId } = seedConversationRun(db);
  assert.ok(conversationId > 0);
  const allowed = ['create_status_event', 'create_output', 'create_trigger'];
  const created = await createPlan(
    pat,
    runId,
    [STATUS_EVENT_STEP(), OUTPUT_STEP(), TRIGGER_STEP()],
    allowed,
  );
  return { pat, db, runId, allowed, created };
}

function assertCreatedPlanShape(
  db: PlatformDatabase,
  created: Awaited<ReturnType<typeof createPlan>>,
  runId: number,
): void {
  assert.equal(created.plan.runId, runId);
  assert.equal(created.plan.stepCount, 3);
  assert.equal(created.plan.status, 'pending');
  assert.deepEqual(
    created.steps.map((item) => item.stepNo),
    [1, 2, 3],
  );
  assert.deepEqual(
    created.steps.map((item) => item.toolName),
    ['create_status_event', 'create_output', 'create_trigger'],
  );
  assert.equal(
    Number(
      (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE tool_name = 'propose_plan'",
          )
          .get() as Row
      ).n,
    ),
    0,
  );
  const rows = created.steps.map((item) => proposalRow(db, Number(item.proposal.id)));
  for (const row of rows) {
    const origin = JSON.parse(String(row.origin)) as Array<Row>;
    assert.equal(origin.length, 1);
    assert.equal(origin[0].tool, 'propose_plan');
    assert.equal(origin[0].seq, 1);
  }
  const step2 = rows[1];
  assert.deepEqual(((JSON.parse(String(step2.payload)) as Row).body as Row).definition, {
    markdown: '复盘正文',
    sourceEventId: { $step: 1 },
  });
  assert.ok(String(step2.summary).includes('引用第 1 步的结果'));
  assert.equal(step2.target_id, null);
}

async function assertPlanHttpView(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  db: PlatformDatabase,
  runId: number,
): Promise<void> {
  const missing = await pat.request('GET', '/api/v1/ai-workbench/runs/999999/plan');
  assert.equal(missing.statusCode, 404);
  assert.equal((missing.json() as { error: { code: string } }).error.code, 'not_found');
  const noPlanRun = seedConversationRun(db);
  const noPlan = await pat.request('GET', `/api/v1/ai-workbench/runs/${noPlanRun.runId}/plan`);
  assert.equal(noPlan.statusCode, 404);
  assert.equal((noPlan.json() as { error: { code: string } }).error.code, 'plan_not_found');
  const httpPlan = await pat.request('GET', `/api/v1/ai-workbench/runs/${runId}/plan`);
  assert.equal(httpPlan.statusCode, 200, httpPlan.body);
  assert.equal(httpPlan.headers['cache-control'], 'no-store');
  const view = (httpPlan.json() as { data: Row }).data;
  assert.equal(view.status, 'pending');
  assert.equal(view.stepCount, 3);
  const stepViews = view.steps as Array<Row>;
  assert.equal(stepViews[1].hasRefs, true);
  assert.equal(stepViews[1].dependsOnStep, 1);
  assert.equal(stepViews[1].dryRunDeferred, true);
  assert.equal(stepViews[1].targetId, undefined, 'PlanView 不返回 payload / targetId');
}

async function assertPlanGuards(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  runId: number,
  created: Awaited<ReturnType<typeof createPlan>>,
): Promise<void> {
  const block = await serviceOf(pat)
    .approveProposal(
      Number(created.steps[1].proposal.id),
      { proposalRevision: 1, confirm: true },
      ACTOR,
    )
    .catch((error: unknown) => error);
  assert.deepEqual(httpErrorOf(block), { status: 409, code: 'plan_step_blocked' });
  const badConfirm = await pat.request('POST', `/api/v1/ai-workbench/runs/${runId}/plan/approve`, {
    body: { confirm: 'true' },
  });
  assert.equal(badConfirm.statusCode, 422, badConfirm.body);
  assert.equal(
    (badConfirm.json() as { error: { code: string } }).error.code,
    'explicit_confirmation_required',
  );
  const token = (await pat.createToken({ name: `${PREFIX}token`, permission: 'readwrite' }))
    .token as string;
  const patDenied = await pat.request('POST', `/api/v1/ai-workbench/runs/${runId}/plan/approve`, {
    token,
    body: { confirm: true },
  });
  assert.equal(patDenied.statusCode, 403, patDenied.body);
}

async function assertPlanLock(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  runId: number,
): Promise<void> {
  const first = serviceOf(pat).approveRunPlan(runId, { confirm: true }, ACTOR);
  const second = serviceOf(pat).approveRunPlan(runId, { confirm: true }, ACTOR);
  const results = await Promise.allSettled([first, second]);
  const fulfilled = results.filter((item) => item.status === 'fulfilled');
  const rejected = results.filter(
    (item): item is PromiseRejectedResult => item.status === 'rejected',
  );
  assert.equal(fulfilled.length, 1, '并发只有一笔执行');
  assert.equal(rejected.length, 1);
  assert.deepEqual(httpErrorOf(rejected[0].reason), { status: 409, code: 'plan_executing' });
}

async function assertPlanExecuted(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  db: PlatformDatabase,
  created: Awaited<ReturnType<typeof createPlan>>,
  runId: number,
): Promise<void> {
  const after = (await serviceOf(pat).getRunPlan(runId)) as unknown as {
    status: string;
    executedCount: number;
    steps: Array<Row>;
  };
  assert.equal(after.status, 'completed');
  assert.equal(after.executedCount, 3);
  const step1Row = proposalRow(db, Number(created.steps[0].proposal.id));
  assert.match(String(step1Row.target_id), /^[1-9][0-9]*$/);
  assert.equal(step1Row.status, 'completed');
  const event = db
    .prepare('SELECT id, title FROM status_page_events ORDER BY id DESC LIMIT 1')
    .get() as Row;
  assert.equal(String(step1Row.target_id), String(event.id));
  assert.equal(event.title, `${PREFIX}事件`);
  const output = db
    .prepare('SELECT id, definition FROM ai_workbench_outputs ORDER BY id DESC LIMIT 1')
    .get() as Row;
  const definition = JSON.parse(String(output.definition)) as Row;
  assert.equal(definition.sourceEventId, Number(event.id));
  assert.equal(definition.markdown, '复盘正文');
  const step2Row = proposalRow(db, Number(created.steps[1].proposal.id));
  assert.deepEqual(((JSON.parse(String(step2Row.payload)) as Row).body as Row).definition, {
    markdown: '复盘正文',
    sourceEventId: { $step: 1 },
  });
  const triggerRow = db
    .prepare('SELECT prompt_template FROM ai_workbench_triggers ORDER BY id DESC LIMIT 1')
    .get() as Row;
  assert.equal(triggerRow.prompt_template, '第一行\n第二行');
  const planAudits = db
    .prepare(
      "SELECT action, target_type, target_id, target_name, detail FROM audit_logs WHERE action = 'ai.plan.approved'",
    )
    .all() as Array<Row>;
  assert.equal(planAudits.length, 1);
  assert.equal(planAudits[0].target_type, 'ai_run');
  assert.equal(Number(planAudits[0].target_id), runId);
  assert.equal(planAudits[0].target_name, `运行 #${runId}`);
  const detail = JSON.parse(String(planAudits[0].detail)) as Row;
  assert.deepEqual(Object.keys(detail).sort(), ['executedCount', 'stepCount']);
  assert.equal(detail.stepCount, 3);
  assert.equal(detail.executedCount, 3);
  const again = await pat.request('POST', `/api/v1/ai-workbench/runs/${runId}/plan/approve`, {
    body: { confirm: true },
  });
  assert.equal(again.statusCode, 409, again.body);
  assert.equal((again.json() as { error: { code: string } }).error.code, 'plan_not_pending');
}

test('AC-07/AC-08：计划创建原子与引用、不落 propose_plan、HTTP 视图与 404/no-store', async (t) => {
  const { pat, db, runId, created } = await setupThreeStepPlan(t);
  assertCreatedPlanShape(db, created, runId);
  await assertPlanHttpView(pat, db, runId);
});

test('AC-09/AC-10/AC-11：跳步 409、confirm 422、PAT 403、单飞锁、跨步执行回写与一条计划审计', async (t) => {
  const { pat, db, runId, created } = await setupThreeStepPlan(t);
  await assertPlanGuards(pat, runId, created);
  await assertPlanLock(pat, runId);
  await assertPlanExecuted(pat, db, created, runId);
});

async function setupRejectPlan(t: test.TestContext) {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, [
    ...PLAN_WRITE_TOOL_NAMES,
    'create_status_event',
    'create_output',
    'create_trigger',
    'delete_trigger',
    'remove_tvbox_sites',
  ]);
  const { runId } = seedConversationRun(db);
  const allowed = ['create_status_event', 'create_output', 'create_trigger'];
  const first = await createPlan(pat, runId, [STATUS_EVENT_STEP(), OUTPUT_STEP()], allowed, 1);
  assert.equal(first.steps.length, 2);
  const count = () =>
    Number((db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as Row).n);
  const otherRun = seedConversationRun(db);
  return { pat, db, runId, allowed, count, before: count(), otherRun };
}

test('AC-07 创建拒绝：一次运行一个计划与删除类步骤固定文案，失败零提案', async (t) => {
  const { pat, runId, allowed, count, before, otherRun } = await setupRejectPlan(t);
  await assert.rejects(
    () => createPlan(pat, runId, [STATUS_EVENT_STEP(), OUTPUT_STEP()], allowed, 2),
    /计划|已有/,
  );
  await assert.rejects(
    () =>
      createPlan(
        pat,
        otherRun.runId,
        [STATUS_EVENT_STEP(), step('delete_trigger', { id: 1 })],
        [...allowed, 'delete_trigger', 'remove_tvbox_sites'],
      ),
    /删除类操作/,
  );
  await assert.rejects(
    () =>
      createPlan(
        pat,
        otherRun.runId,
        [
          STATUS_EVENT_STEP(),
          step('remove_tvbox_sites', { id: 1, expectedRevision: 1, body: { names: ['x'] } }),
        ],
        [...allowed, 'remove_tvbox_sites'],
      ),
    /删除类操作/,
  );
  assert.equal(count(), before, '失败零提案');
});

function outputStepWithRefs(
  sourceEventId: unknown,
  refs?: Record<string, unknown>,
): ReturnType<typeof step> {
  return step(
    'create_output',
    {
      body: {
        title: 'x',
        type: 'postmortem',
        definition: { markdown: 'x', sourceEventId },
      },
    },
    refs,
  );
}

function badRefSteps(): Array<ReturnType<typeof step>> {
  return [
    outputStepWithRefs({ $step: 1 }, { 'body.title': { $step: 1 } }),
    outputStepWithRefs({ $step: 2 }, { 'body.definition.sourceEventId': { $step: 2 } }),
    outputStepWithRefs({ $step: 1, x: 2 }, { 'body.definition.sourceEventId': { $step: 1, x: 2 } }),
    outputStepWithRefs({ $step: 1 }, { 'body.definition.sourceEventId': { $step: '1' } }),
    outputStepWithRefs({ $step: 1 }),
  ];
}

test('AC-07 引用封闭：槽位/自引用/形状/args 记号/来源工具不匹配均拒绝且零新增', async (t) => {
  const { pat, allowed, count, before, otherRun } = await setupRejectPlan(t);
  for (const [index, bad] of badRefSteps().entries()) {
    await assert.rejects(
      () => createPlan(pat, otherRun.runId, [STATUS_EVENT_STEP(), bad], allowed),
      () => true,
      `引用封闭负向 ${index + 1}`,
    );
  }
  await assert.rejects(
    () =>
      createPlan(
        pat,
        otherRun.runId,
        [
          step('create_trigger', {
            body: { name: 't', type: 'cron', schedule: '0 8 * * *', promptTemplate: 'p' },
          }),
          outputStepWithRefs({ $step: 1 }, { 'body.definition.sourceEventId': { $step: 1 } }),
        ],
        allowed,
      ),
    /引用|args|非法/,
  );
  assert.equal(count(), before, '全部失败后提案仍为零新增');
});

async function seedTamperedStopPlan(t: test.TestContext): Promise<{
  pat: Awaited<ReturnType<typeof createPatContext>>;
  db: PlatformDatabase;
  failRun: { runId: number };
  failPlan: Awaited<ReturnType<typeof createPlan>>;
}> {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, [
    ...PLAN_WRITE_TOOL_NAMES,
    'create_status_event',
    'create_output',
    'create_trigger',
  ]);
  const allowed = ['create_status_event', 'create_output', 'create_trigger'];
  const failRun = seedConversationRun(db);
  const failPlan = await createPlan(
    pat,
    failRun.runId,
    [STATUS_EVENT_STEP(), OUTPUT_STEP(), TRIGGER_STEP()],
    allowed,
  );
  const step2Id = Number(failPlan.steps[1].proposal.id);
  db.prepare('UPDATE ai_workbench_proposals SET payload = ? WHERE id = ?').run(
    JSON.stringify({
      body: {
        title: 123,
        type: 'postmortem',
        definition: { markdown: 'x', sourceEventId: { $step: 1 } },
      },
    }),
    step2Id,
  );
  return { pat, db, failRun, failPlan };
}

test('AC-09/AC-11/AC-13 失败停点：第 1 步完成保留、第 2 步失败、第 3 步取消与计划审计 stoppedAtStep', async (t) => {
  const { pat, db, failRun } = await seedTamperedStopPlan(t);
  const stoppedView = (await serviceOf(pat).approveRunPlan(
    failRun.runId,
    { confirm: true },
    ACTOR,
  )) as unknown as {
    status: string;
    executedCount: number;
    steps: Array<Row>;
  };
  assert.equal(stoppedView.status, 'stopped');
  assert.match(String(stoppedView.steps[0].status), /completed/);
  assert.equal(stoppedView.steps[1].status, 'failed');
  assert.equal(stoppedView.steps[2].status, 'cancelled');
  assert.equal(stoppedView.executedCount, 1);
  const failedAudit = db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'ai.plan.approved' ORDER BY id DESC LIMIT 1",
    )
    .get() as Row;
  const failedDetail = JSON.parse(String(failedAudit.detail)) as Row;
  assert.equal(failedDetail.stoppedAtStep, 2);
  assert.equal(failedDetail.executedCount, 1);
  assert.equal(failedDetail.stepCount, 3);
  assert.ok(
    typeof failedDetail.stoppedReason === 'string' && failedDetail.stoppedReason.length > 0,
  );
});

test('AC-09 停点后单步批准被拒 409 plan_stopped；拒绝后取消剩余计划 cancelled', async (t) => {
  const { pat, db, failRun, failPlan } = await seedTamperedStopPlan(t);
  await serviceOf(pat).approveRunPlan(failRun.runId, { confirm: true }, ACTOR);
  const step3Id = Number(failPlan.steps[2].proposal.id);
  const blocked = await serviceOf(pat)
    .approveProposal(step3Id, { proposalRevision: 1, confirm: true }, ACTOR)
    .catch((e: unknown) => e);
  assert.deepEqual(httpErrorOf(blocked), { status: 409, code: 'plan_stopped' });
  const failAfter = (await serviceOf(pat).getRunPlan(failRun.runId)) as unknown as {
    status: string;
    steps: Array<Row>;
  };
  assert.equal(failAfter.status, 'stopped');
  assert.equal(failAfter.steps[2].status, 'cancelled');
  const cancelRun = seedConversationRun(db);
  const allowed = ['create_status_event', 'create_output'];
  const cancelPlan = await createPlan(
    pat,
    cancelRun.runId,
    [STATUS_EVENT_STEP(), OUTPUT_STEP()],
    allowed,
  );
  const c1 = Number(cancelPlan.steps[0].proposal.id);
  const c2 = Number(cancelPlan.steps[1].proposal.id);
  await serviceOf(pat).rejectProposal(c1, { proposalRevision: 1 }, ACTOR);
  const cancelBlocked = await serviceOf(pat)
    .approveProposal(c2, { proposalRevision: 1, confirm: true }, ACTOR)
    .catch((e: unknown) => e);
  assert.deepEqual(httpErrorOf(cancelBlocked), { status: 409, code: 'plan_stopped' });
  await serviceOf(pat).rejectProposal(c2, { proposalRevision: 1 }, ACTOR);
  const cancelledView = (await serviceOf(pat).getRunPlan(cancelRun.runId)) as unknown as {
    status: string;
    steps: Array<Row>;
  };
  assert.equal(cancelledView.status, 'cancelled');
  assert.equal(cancelledView.steps[0].status, 'rejected');
  assert.equal(cancelledView.steps[1].status, 'rejected');
});

test('AC-09 可重试停点：retryableStep 与单步重批成功后计划完成且未整体确认不写计划审计', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, [...PLAN_WRITE_TOOL_NAMES, 'create_status_event', 'create_output']);
  const allowed = ['create_status_event', 'create_output'];
  const retryRun = seedConversationRun(db);
  const retryPlan = await createPlan(
    pat,
    retryRun.runId,
    [STATUS_EVENT_STEP(), OUTPUT_STEP()],
    allowed,
  );
  const r1 = Number(retryPlan.steps[0].proposal.id);
  const r2 = Number(retryPlan.steps[1].proposal.id);
  await serviceOf(pat).approveProposal(r1, { proposalRevision: 1, confirm: true }, ACTOR);
  db.prepare(
    "UPDATE ai_workbench_proposals SET status = 'failed', failure_kind = 'engine_unavailable', retryable = 1, decided_by = 'system', updated_at = updated_at + 1 WHERE id = ?",
  ).run(r2);
  const retryView = (await serviceOf(pat).getRunPlan(retryRun.runId)) as {
    status: string;
    retryableStep?: number;
    canApproveAll: boolean;
  };
  assert.equal(retryView.status, 'stopped');
  assert.equal(retryView.retryableStep, 2);
  assert.equal(retryView.canApproveAll, false);
  const retried = (await serviceOf(pat).approveProposal(
    r2,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(retried.data?.status, 'completed', '可重试步骤单步重批成功');
  const afterRetry = (await serviceOf(pat).getRunPlan(retryRun.runId)) as {
    status: string;
    executedCount: number;
  };
  assert.equal(afterRetry.status, 'completed');
  assert.equal(afterRetry.executedCount, 2);
  const retryAudits = db
    .prepare(
      "SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'ai.plan.approved' AND target_id = ?",
    )
    .get(retryRun.runId) as Row;
  assert.equal(Number(retryAudits.n), 0, '未触发整体确认不写计划审计');
});

test('AC-12 执行前篡改 payload 失败关闭；计划内步骤不可越序；运行进行中拒绝整体确认', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  const tools = [...PLAN_WRITE_TOOL_NAMES, 'create_status_event', 'create_output'];
  syncAndEnable(db, pat, tools);
  const running = seedConversationRun(db, { status: 'running' });
  const allowed = ['create_status_event', 'create_output'];
  const plan = await createPlan(pat, running.runId, [STATUS_EVENT_STEP(), OUTPUT_STEP()], allowed);
  const active = await serviceOf(pat)
    .approveRunPlan(running.runId, { confirm: true }, ACTOR)
    .catch((e: unknown) => e);
  assert.deepEqual(httpErrorOf(active), { status: 409, code: 'plan_run_active' });
  // 第 2 步还未轮到（第 1 步未完成）→ 单步批准被服务端顺序拦截 409（不发请求级执行）
  const step1Id = Number(plan.steps[0].proposal.id);
  const step2Id = Number(plan.steps[1].proposal.id);
  const early = await serviceOf(pat)
    .approveProposal(step2Id, { proposalRevision: 1, confirm: true }, ACTOR)
    .catch((e: unknown) => e);
  assert.deepEqual(httpErrorOf(early), { status: 409, code: 'plan_step_blocked' });
  // 完成第 1 步后篡改第 2 步 payload 为含凭据样式 → 执行前复检失败关闭、零产出写入
  const r1 = (await serviceOf(pat).approveProposal(
    step1Id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(r1.data?.status, 'completed');
  const outputsBefore = Number(
    (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_outputs').get() as Row).n,
  );
  db.prepare('UPDATE ai_workbench_proposals SET payload = ? WHERE id = ?').run(
    JSON.stringify({
      body: {
        title: 'x',
        type: 'postmortem',
        definition: { markdown: 'sk-secret-leak', sourceEventId: 1 },
      },
    }),
    step2Id,
  );
  const rev = Number(
    (
      db
        .prepare('SELECT proposal_revision FROM ai_workbench_proposals WHERE id = ?')
        .get(step2Id) as Row
    ).proposal_revision,
  );
  const tampered = (await serviceOf(pat).approveProposal(
    step2Id,
    { proposalRevision: rev, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(tampered.data?.status, 'failed');
  assert.ok(
    ['validation_failed', 'payload_sanitized'].includes(String(tampered.data?.failureKind)),
  );
  const outputsAfter = Number(
    (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_outputs').get() as Row).n,
  );
  assert.equal(outputsAfter, outputsBefore, '失败关闭零写入');
});

/* ------------------- 测试阶段补齐：★U-01/02/03/06/07/10/11/12/13/14 对抗矩阵 ------------------- */

function countRowsOf(db: PlatformDatabase, table: string): number {
  return Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as Row).n);
}

function countAudits(
  db: PlatformDatabase,
  action: string,
  extraWhere = '',
  params: Array<string | number> = [],
): number {
  return Number(
    (
      db
        .prepare(`SELECT COUNT(*) AS n FROM audit_logs WHERE action = ?${extraWhere}`)
        .get(action, ...params) as Row
    ).n,
  );
}

function seedStatusEventRow(db: PlatformDatabase, id: number, title: string): void {
  db.prepare(
    `INSERT INTO status_page_events (id, title, status, created_at, updated_at, resolved_at)
     VALUES (?, ?, 'resolved', 1, 1, 1)`,
  ).run(id, title);
}

function eventStep(title: string): ReturnType<typeof step> {
  return step('create_status_event', {
    body: { title: `${PREFIX}${title}`, scopeType: 'all', note: '计划步骤' },
  });
}

function numericOutputStep(eventId: number): ReturnType<typeof step> {
  return step('create_output', {
    body: {
      title: `${PREFIX}数值产出`,
      type: 'postmortem',
      definition: { markdown: '数值正文', sourceEventId: eventId },
    },
  });
}

async function setupRefScenario(t: test.TestContext) {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, [...PLAN_WRITE_TOOL_NAMES, 'create_status_event', 'create_output']);
  return { pat, db };
}

async function runRefPlanStep1(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  db: PlatformDatabase,
  eventTitle: string,
): Promise<{ step1Id: number; step2Id: number }> {
  const { runId } = seedConversationRun(db);
  const plan = await createPlan(
    pat,
    runId,
    [eventStep(eventTitle), OUTPUT_STEP()],
    ['create_status_event', 'create_output'],
  );
  const step1Id = Number(plan.steps[0].proposal.id);
  const step2Id = Number(plan.steps[1].proposal.id);
  const approved = (await serviceOf(pat).approveProposal(
    step1Id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(approved.data?.status, 'completed');
  return { step1Id, step2Id };
}

test('★U-01 步骤门禁：角色可见性 / enabled=0 / stale=1 整单拒绝且零提案', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, [
    ...PLAN_WRITE_TOOL_NAMES,
    'create_status_event',
    'create_output',
    'create_trigger',
  ]);
  db.prepare(
    "UPDATE ai_workbench_capabilities SET role_visibility = ? WHERE tool_name IN ('propose_plan','create_status_event','create_output')",
  ).run(JSON.stringify(['配置师']));
  db.prepare(
    "UPDATE ai_workbench_capabilities SET role_visibility = ? WHERE tool_name = 'create_trigger'",
  ).run(JSON.stringify(['其他角色']));
  const policy = ['propose_plan', 'create_status_event', 'create_output', 'create_trigger'];
  const allowed = visibleToolNames(policy, selectAgentCapabilities(db, '配置师', policy));
  assert.equal(allowed.includes('create_trigger'), false, '角色不可见 create_trigger');
  const before = countRowsOf(db, 'ai_workbench_proposals');
  const { runId } = seedConversationRun(db);
  await assert.rejects(
    () => createPlan(pat, runId, [STATUS_EVENT_STEP(), TRIGGER_STEP()], allowed),
    /不在当前角色可用范围/,
  );
  db.prepare(
    "UPDATE ai_workbench_capabilities SET role_visibility = ?, enabled = 0 WHERE tool_name = 'create_trigger'",
  ).run(JSON.stringify(['配置师']));
  const disabledRun = seedConversationRun(db);
  await assert.rejects(
    () =>
      createPlan(
        pat,
        disabledRun.runId,
        [STATUS_EVENT_STEP(), TRIGGER_STEP()],
        ['create_status_event', 'create_trigger'],
      ),
    /未启用或声明已变更/,
  );
  db.prepare(
    "UPDATE ai_workbench_capabilities SET enabled = 1, stale = 1 WHERE tool_name = 'create_trigger'",
  ).run();
  const staleRun = seedConversationRun(db);
  await assert.rejects(
    () =>
      createPlan(
        pat,
        staleRun.runId,
        [STATUS_EVENT_STEP(), TRIGGER_STEP()],
        ['create_status_event', 'create_trigger'],
      ),
    /未启用或声明已变更/,
  );
  assert.equal(countRowsOf(db, 'ai_workbench_proposals'), before, '全部门禁拒绝零提案');
});

test('★U-02 能力行篡改：步骤工具 risk 改为 delete 仍按删除类固定文案拒绝且零提案', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, [...PLAN_WRITE_TOOL_NAMES, 'create_status_event', 'create_output']);
  db.prepare(
    "UPDATE ai_workbench_capabilities SET risk = 'delete', elevated = 0 WHERE tool_name = 'create_status_event'",
  ).run();
  const before = countRowsOf(db, 'ai_workbench_proposals');
  const { runId } = seedConversationRun(db);
  await assert.rejects(
    () =>
      createPlan(
        pat,
        runId,
        [STATUS_EVENT_STEP(), OUTPUT_STEP()],
        ['create_status_event', 'create_output'],
      ),
    /删除类操作/,
  );
  assert.equal(countRowsOf(db, 'ai_workbench_proposals'), before);
});

async function seedFiveProposalsInRun(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  db: PlatformDatabase,
  runId: number,
): Promise<void> {
  for (let index = 0; index < 5; index += 1) {
    await serviceOf(pat).createWriteProposal({
      toolName: 'create_status_event',
      capability: capabilityOf(db, 'create_status_event'),
      args: { body: { title: `${PREFIX}预置${index}`, scopeType: 'all', note: 'n' } },
      runContext: { runId, actor: 'admin' },
      allowedTools: ['create_status_event', 'create_output'],
    });
  }
}

test('★U-03 限额与原子性：同运行 5 提案建 6 步拒绝；第 5 步 dryRun 失败全回滚零变化', async (t) => {
  const { pat, db } = await setupRefScenario(t);
  const allowed = ['create_status_event', 'create_output'];
  const seeded = seedConversationRun(db);
  await seedFiveProposalsInRun(pat, db, seeded.runId);
  const before = countRowsOf(db, 'ai_workbench_proposals');
  const sixSteps = Array.from({ length: 6 }, (_, index) => eventStep(`限额${index}`));
  await assert.rejects(
    () => createPlan(pat, seeded.runId, sixSteps, allowed),
    /单运行提案数量已达上限/,
  );
  assert.equal(countRowsOf(db, 'ai_workbench_proposals'), before);
  const failRun = seedConversationRun(db);
  const snapshot = () => ({
    proposals: countRowsOf(db, 'ai_workbench_proposals'),
    audits: countRowsOf(db, 'audit_logs'),
    events: countRowsOf(db, 'ai_workbench_run_events'),
  });
  const beforeFail = snapshot();
  const failing = step('create_output', {
    body: {
      title: `${PREFIX}坏产出`,
      type: 'postmortem',
      definition: { markdown: 'x', sourceEventId: 999999 },
    },
  });
  await assert.rejects(
    () =>
      createPlan(
        pat,
        failRun.runId,
        [eventStep('原子1'), eventStep('原子2'), eventStep('原子3'), eventStep('原子4'), failing],
        allowed,
      ),
    /关联事件不存在/,
  );
  assert.deepEqual(snapshot(), beforeFail, '第 5 步失败整单回滚');
});

test('★U-03 全局限额与并发一次计划：未决 46 建 8 步拒绝；并发两次 propose_plan 仅一个计划', async (t) => {
  const { pat, db } = await setupRefScenario(t);
  const insert = db.prepare(
    `INSERT INTO ai_workbench_proposals
       (number_text, tool_name, operation_id, method, path, kind, target_type, title, payload,
        summary, risk, elevated, status, origin, created_by, created_at, updated_at)
     VALUES (?, 'create_status_event', 'seedOp', 'POST', '/seed', 'create', 'status_event', ?,
             '{"body":{}}', '', 'write', 0, 'pending', '[]', 'seed', 0, 0)`,
  );
  for (let index = 0; index < 46; index += 1) {
    insert.run(`PB-SEED-${PREFIX}${index}`, `seed-${index}`);
  }
  const globalRun = seedConversationRun(db);
  const eightSteps = Array.from({ length: 8 }, (_, index) => eventStep(`全局${index}`));
  await assert.rejects(
    () => createPlan(pat, globalRun.runId, eightSteps, ['create_status_event', 'create_output']),
    /未决提案数量已达上限/,
  );
  assert.equal(countRowsOf(db, 'ai_workbench_proposals'), 46, '全局拒绝零新增');
  const raceRun = seedConversationRun(db);
  const results = await Promise.allSettled([
    createPlan(
      pat,
      raceRun.runId,
      [eventStep('并发甲'), eventStep('并发乙')],
      ['create_status_event', 'create_output'],
      1,
    ),
    createPlan(
      pat,
      raceRun.runId,
      [eventStep('并发丙'), eventStep('并发丁')],
      ['create_status_event', 'create_output'],
      2,
    ),
  ]);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(results.filter((item) => item.status === 'rejected').length, 1);
  assert.equal(
    Number(
      (
        db
          .prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals WHERE run_id = ?')
          .get(raceRun.runId) as Row
      ).n,
    ),
    2,
    '并发两次仅落一个计划',
  );
});

test('★U-06 引用解析：target_id 为空/非整数/无对应事件 → 第 2 步 failed(target_missing) 零写入', async (t) => {
  for (const [label, target] of [
    ['empty', ''],
    ['non-int', 'abc'],
    ['no-event', '999999'],
  ] as const) {
    const { pat, db } = await setupRefScenario(t);
    const ids = await runRefPlanStep1(pat, db, `事件-${label}`);
    db.prepare('UPDATE ai_workbench_proposals SET target_id = ? WHERE id = ?').run(
      target,
      ids.step1Id,
    );
    const before = countRowsOf(db, 'ai_workbench_outputs');
    const result = (await serviceOf(pat).approveProposal(
      ids.step2Id,
      { proposalRevision: 1, confirm: true },
      ACTOR,
    )) as { data?: Row };
    assert.equal(result.data?.status, 'failed', label);
    assert.equal(result.data?.failureKind, 'target_missing', label);
    assert.equal(countRowsOf(db, 'ai_workbench_outputs'), before, `${label} 零写入`);
  }
});

test('★U-06 引用解析：target_id 改为另一运行的事件编号 → 第 2 步 failed(target_missing) 零写入', async (t) => {
  const { pat, db } = await setupRefScenario(t);
  const ids = await runRefPlanStep1(pat, db, '事件-他运行');
  seedStatusEventRow(db, 77, `${PREFIX}另一运行事件`);
  db.prepare('UPDATE ai_workbench_proposals SET target_id = ? WHERE id = ?').run('77', ids.step1Id);
  const before = countRowsOf(db, 'ai_workbench_outputs');
  const result = (await serviceOf(pat).approveProposal(
    ids.step2Id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(result.data?.status, 'failed');
  assert.equal(result.data?.failureKind, 'target_missing');
  assert.equal(countRowsOf(db, 'ai_workbench_outputs'), before);
});

function rewriteStepRef(db: PlatformDatabase, proposalId: number, stepNo: number): void {
  const row = db
    .prepare('SELECT payload FROM ai_workbench_proposals WHERE id = ?')
    .get(proposalId) as Row;
  const payload = JSON.parse(String(row.payload)) as {
    body: { definition: Record<string, unknown> };
  };
  payload.body.definition.sourceEventId = { $step: stepNo };
  db.prepare('UPDATE ai_workbench_proposals SET payload = ? WHERE id = ?').run(
    JSON.stringify(payload),
    proposalId,
  );
}

test('★U-06/B-01 前向与自引用：直改 payload 指向当前或后续步 → 第 2 步 failed(target_missing) 零写入', async (t) => {
  for (const [label, refStep] of [
    ['self', 2],
    ['future', 3],
  ] as const) {
    const { pat, db } = await setupRefScenario(t);
    const ids = await runRefPlanStep1(pat, db, `事件-${label}`);
    rewriteStepRef(db, ids.step2Id, refStep);
    const before = countRowsOf(db, 'ai_workbench_outputs');
    const result = (await serviceOf(pat).approveProposal(
      ids.step2Id,
      { proposalRevision: 1, confirm: true },
      ACTOR,
    )) as { data?: Row };
    assert.equal(result.data?.status, 'failed', label);
    assert.equal(result.data?.failureKind, 'target_missing', label);
    assert.equal(countRowsOf(db, 'ai_workbench_outputs'), before, `${label} 零写入`);
  }
});

async function setupNonPrecedingRef(t: test.TestContext) {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, [...PLAN_WRITE_TOOL_NAMES, 'create_status_event', 'create_output']);
  const { runId } = seedConversationRun(db);
  const plan = await createPlan(
    pat,
    runId,
    [eventStep('前序'), OUTPUT_STEP(), eventStep('后续')],
    ['create_status_event', 'create_output'],
  );
  const step1Id = Number(plan.steps[0].proposal.id);
  const step2Id = Number(plan.steps[1].proposal.id);
  const step3Id = Number(plan.steps[2].proposal.id);
  await serviceOf(pat).approveProposal(step1Id, { proposalRevision: 1, confirm: true }, ACTOR);
  const eventId = Number(proposalRow(db, step1Id).target_id);
  db.prepare(
    "UPDATE ai_workbench_proposals SET status = 'completed', target_id = ? WHERE id = ?",
  ).run(String(eventId), step3Id);
  db.prepare(
    `INSERT INTO audit_logs
       (created_at, action, target_type, target_id, target_name, detail, username, ip, user_agent, request_id)
     VALUES ('2026-01-01T00:00:00.000Z', 'status_event.create', 'status_event', ?, '事件', '{}', 'admin', '', '', ?)`,
  ).run(eventId, `proposal-${step3Id}`);
  rewriteStepRef(db, step2Id, 3);
  return { pat, db, step2Id };
}

test('★U-06/B-01 来源步骤非前序：后续步已 completed 且有溯源仍判 target_missing 零写入', async (t) => {
  const { pat, db, step2Id } = await setupNonPrecedingRef(t);
  const before = countRowsOf(db, 'ai_workbench_outputs');
  const blocked = (await serviceOf(pat).approveProposal(
    step2Id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(blocked.data?.status, 'failed');
  assert.equal(blocked.data?.failureKind, 'target_missing');
  assert.equal(countRowsOf(db, 'ai_workbench_outputs'), before, '后续步来源零写入');
});

test('★U-07 数值冒充：sourceEventId 数值不视为引用；不存在拒绝、存在则普通创建', async (t) => {
  const { pat, db } = await setupRefScenario(t);
  const { runId } = seedConversationRun(db);
  const allowed = ['create_status_event', 'create_output'];
  await assert.rejects(
    () => createPlan(pat, runId, [STATUS_EVENT_STEP(), numericOutputStep(12345)], allowed),
    /关联事件不存在/,
  );
  seedStatusEventRow(db, 55, `${PREFIX}已有事件`);
  await createPlan(pat, runId, [STATUS_EVENT_STEP(), numericOutputStep(55)], allowed);
  const view = (await serviceOf(pat).getRunPlan(runId)) as unknown as { steps: Array<Row> };
  assert.equal(view.steps[1].hasRefs, false);
  assert.equal(view.steps[1].dependsOnStep, null);
  assert.equal(view.steps[1].dryRunDeferred, false);
  const finalView = (await serviceOf(pat).approveRunPlan(
    runId,
    { confirm: true },
    ACTOR,
  )) as unknown as {
    status: string;
  };
  assert.equal(finalView.status, 'completed');
  const output = db
    .prepare('SELECT definition FROM ai_workbench_outputs ORDER BY id DESC LIMIT 1')
    .get() as Row;
  assert.equal((JSON.parse(String(output.definition)) as Row).sourceEventId, 55);
  const rows = db
    .prepare('SELECT payload FROM ai_workbench_proposals WHERE run_id = ? ORDER BY id ASC')
    .all(runId) as Array<{ payload: string }>;
  const payload = JSON.parse(String(rows[1].payload)) as Row;
  assert.equal(
    ((payload.body as Row).definition as Row).sourceEventId,
    55,
    'payload 保留数值非记号',
  );
});

test('★U-10 并发冲突停止：步骤 executing 时整体确认零副作用、其后步骤保持待处理且不写计划审计', async (t) => {
  const { pat, db } = await setupRefScenario(t);
  const { runId } = seedConversationRun(db);
  const plan = await createPlan(
    pat,
    runId,
    [eventStep('冲突1'), OUTPUT_STEP()],
    ['create_status_event', 'create_output'],
  );
  const step1Id = Number(plan.steps[0].proposal.id);
  db.prepare("UPDATE ai_workbench_proposals SET status = 'executing' WHERE id = ?").run(step1Id);
  const view = (await serviceOf(pat).approveRunPlan(
    runId,
    { confirm: true },
    ACTOR,
  )) as unknown as {
    status: string;
    steps: Array<Row>;
  };
  assert.equal(view.status, 'executing');
  assert.equal(view.steps[1].status, 'awaiting_approval', '并发冲突停止不取消其后步骤');
  assert.equal(countAudits(db, 'ai.plan.approved', ' AND target_id = ?', [runId]), 0);
  assert.equal(countAudits(db, 'ai.proposal.cancelled'), 0);
});

test('★U-10 单飞锁与整体确认期间单步批准：并发只执行一次、单步冲突不重复执行', async (t) => {
  const { pat, db } = await setupRefScenario(t);
  const { runId } = seedConversationRun(db);
  await createPlan(
    pat,
    runId,
    [eventStep('锁1'), OUTPUT_STEP()],
    ['create_status_event', 'create_output'],
  );
  const results = await Promise.allSettled([
    serviceOf(pat).approveRunPlan(runId, { confirm: true }, ACTOR),
    serviceOf(pat).approveRunPlan(runId, { confirm: true }, ACTOR),
  ]);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
  const rejected = results.filter(
    (item): item is PromiseRejectedResult => item.status === 'rejected',
  );
  assert.deepEqual(httpErrorOf(rejected[0].reason), { status: 409, code: 'plan_executing' });
  assert.equal(countRowsOf(db, 'status_page_events'), 1, '步骤只执行一次');
  assert.equal(countAudits(db, 'ai.plan.approved'), 1);
  assert.equal(countAudits(db, 'ai.proposal.approved'), 2);
  assert.equal(countAudits(db, 'ai.proposal.executed'), 2, '每步各有 executed 审计');
});

test('★U-10 整体确认期间单步批准同一步骤：单步冲突、步骤只执行一次', async (t) => {
  const { pat, db } = await setupRefScenario(t);
  const { runId } = seedConversationRun(db);
  const plan = await createPlan(
    pat,
    runId,
    [eventStep('并发单步'), OUTPUT_STEP()],
    ['create_status_event', 'create_output'],
  );
  const step1Id = Number(plan.steps[0].proposal.id);
  const planPromise = serviceOf(pat).approveRunPlan(runId, { confirm: true }, ACTOR);
  const single = await serviceOf(pat)
    .approveProposal(step1Id, { proposalRevision: 1, confirm: true }, ACTOR)
    .then((res: unknown) => ({ ok: true, res }))
    .catch((error: unknown) => ({ ok: false, error }));
  const view = (await planPromise) as unknown as { status: string };
  assert.equal(view.status, 'completed');
  assert.equal(single.ok, false);
  assert.deepEqual(httpErrorOf((single as { error: unknown }).error), {
    status: 409,
    code: 'proposal_revision_conflict',
  });
  assert.equal(countRowsOf(db, 'status_page_events'), 1);
  assert.equal(countAudits(db, 'ai.proposal.approved', ' AND target_id = ?', [step1Id]), 1);
  assert.equal(countAudits(db, 'ai.plan.approved'), 1);
});

test('★U-11 confirm 严格布尔：{} / "true" / 1 / "1" / 额外键均 422、状态不变、无审计', async (t) => {
  const { pat, db, runId } = await setupThreeStepPlan(t);
  const statuses = () =>
    (
      db
        .prepare('SELECT status FROM ai_workbench_proposals WHERE run_id = ? ORDER BY id ASC')
        .all(runId) as Array<Row>
    ).map((row) => String(row.status));
  const before = statuses();
  for (const body of [
    {},
    { confirm: 'true' },
    { confirm: 1 },
    { confirm: '1' },
    { confirm: true, x: 1 },
  ]) {
    const res = await pat.request('POST', `/api/v1/ai-workbench/runs/${runId}/plan/approve`, {
      body,
    });
    assert.equal(res.statusCode, 422, JSON.stringify(body));
  }
  assert.deepEqual(statuses(), before, '状态不变');
  assert.equal(countAudits(db, 'ai.plan.approved'), 0);
  assert.equal(countAudits(db, 'ai.proposal.approved'), 0);
  assert.equal(countAudits(db, 'ai.proposal.executed'), 0);
});

test('★U-12 启动收敛：第 2 步 executing 经启动收敛为 failed，其后步骤保持待处理不可单独批准', async (t) => {
  const { pat, db, runId, created } = await setupThreeStepPlan(t);
  const step2Id = Number(created.steps[1].proposal.id);
  const step3Id = Number(created.steps[2].proposal.id);
  db.prepare("UPDATE ai_workbench_proposals SET status = 'executing' WHERE id = ?").run(step2Id);
  serviceOf(pat).convergeAtStartup();
  const failed = db
    .prepare('SELECT status, failure_kind, retryable FROM ai_workbench_proposals WHERE id = ?')
    .get(step2Id) as Row;
  assert.equal(failed.status, 'failed');
  assert.equal(failed.failure_kind, 'interrupted');
  assert.equal(Number(failed.retryable), 0);
  const view = (await serviceOf(pat).getRunPlan(runId)) as unknown as {
    status: string;
    statusLabel: string;
    steps: Array<Row>;
  };
  assert.equal(view.status, 'stopped');
  assert.equal(view.statusLabel, '停于第 2 步');
  assert.ok(['pending', 'awaiting_approval'].includes(String(view.steps[2].status)));
  const blocked = await serviceOf(pat)
    .approveProposal(step3Id, { proposalRevision: 1, confirm: true }, ACTOR)
    .catch((error: unknown) => error);
  assert.deepEqual(httpErrorOf(blocked), { status: 409, code: 'plan_stopped' });
  assert.equal(countAudits(db, 'ai.plan.approved'), 0);
});

function tamperCases(): Array<[string, (payload: Row) => Row, string]> {
  const setMarkdown = (payload: Row, markdown: string): Row => {
    ((payload.body as Row).definition as Row).markdown = markdown;
    return payload;
  };
  return [
    ['sk', (payload) => setMarkdown(payload, 'sk-secret-leak'), 'payload_sanitized'],
    ['token', (payload) => setMarkdown(payload, '正文 token=abc'), 'payload_sanitized'],
    [
      'unknown-top',
      (payload) => {
        payload.extra = 1;
        return payload;
      },
      'validation_failed',
    ],
    [
      'unknown-nested',
      (payload) => {
        ((payload.body as Row).definition as Row).extraKey = 1;
        return payload;
      },
      'validation_failed',
    ],
    [
      'bad-type',
      (payload) => {
        (payload.body as Row).title = 123;
        return payload;
      },
      'validation_failed',
    ],
  ];
}

test('★U-13 篡改 payload 矩阵：凭据样式/未知键/非法类型失败关闭零写入', async (t) => {
  for (const [label, mutate, expectedKind] of tamperCases()) {
    const { pat, db } = await setupRefScenario(t);
    const ids = await runRefPlanStep1(pat, db, `篡改-${label}`);
    const row = proposalRow(db, ids.step2Id);
    const payload = mutate(JSON.parse(String(row.payload)) as Row);
    db.prepare('UPDATE ai_workbench_proposals SET payload = ? WHERE id = ?').run(
      JSON.stringify(payload),
      ids.step2Id,
    );
    const before = countRowsOf(db, 'ai_workbench_outputs');
    const result = (await serviceOf(pat).approveProposal(
      ids.step2Id,
      { proposalRevision: 1, confirm: true },
      ACTOR,
    )) as { data?: Row };
    assert.equal(result.data?.status, 'failed', label);
    assert.equal(result.data?.failureKind, expectedKind, label);
    assert.equal(countRowsOf(db, 'ai_workbench_outputs'), before, `${label} 零写入`);
  }
});

const TRIGGER_TOOL_ARGS: Array<[string, Record<string, unknown>]> = [
  ['propose_plan', { body: { goal: '无人值守计划', steps: [] } }],
  ['merge_tvbox_sites', {}],
  ['remove_tvbox_sites', {}],
  ['adopt_output_draft', { id: 1 }],
];

test('★U-14 触发器来源隔离：四件新写工具分发层 not_in_policy + 创建层拒绝，无提案无计划', async (t) => {
  const pat = await createPatContext(t);
  const db = dbOf(pat);
  syncAndEnable(db, pat, [
    ...PLAN_WRITE_TOOL_NAMES,
    'merge_tvbox_sites',
    'remove_tvbox_sites',
    'adopt_output_draft',
    'create_status_event',
    'create_output',
  ]);
  const triggerRunId = seedConversationRun(db, { source: 'trigger' }).runId;
  const dispatcher = createToolDispatcher({
    db,
    writeTools: { createProposal: (input) => serviceOf(pat).createWriteProposal(input) },
  });
  for (const [toolName, args] of TRIGGER_TOOL_ARGS) {
    await assert.rejects(
      () =>
        dispatcher({
          toolName,
          args,
          allowedTools: [toolName],
          signal: new AbortController().signal,
          context: { runId: triggerRunId, actor: 'admin' },
        }),
      (error: unknown) => (error as { code?: string }).code === 'not_in_policy',
      `${toolName} 分发层拒绝`,
    );
    await assert.rejects(
      () =>
        serviceOf(pat).createWriteProposal({
          toolName,
          capability: capabilityOf(db, toolName),
          args,
          runContext: { runId: triggerRunId, actor: 'admin' },
          allowedTools: [toolName],
        }),
      /无法生成计划|触发器来源运行不可生成/,
      `${toolName} 创建层拒绝`,
    );
  }
  assert.equal(countRowsOf(db, 'ai_workbench_proposals'), 0);
  const plan = await pat.request('GET', `/api/v1/ai-workbench/runs/${triggerRunId}/plan`);
  assert.equal(plan.statusCode, 404);
  assert.equal((plan.json() as { error: { code: string } }).error.code, 'plan_not_found');
});

test('AC-11/★U-12 计划 6 态派生：pending / partial / executing / cancelled / stopped / completed 与 statusLabel', async (t) => {
  const { pat, db, runId, created } = await setupThreeStepPlan(t);
  const ids = created.steps.map((item) => Number(item.proposal.id));
  const setStatus = (id: number, status: string) =>
    db.prepare('UPDATE ai_workbench_proposals SET status = ? WHERE id = ?').run(status, id);
  const view = async () =>
    (await serviceOf(pat).getRunPlan(runId)) as unknown as {
      status: string;
      statusLabel: string;
      executedCount: number;
    };
  assert.deepEqual([(await view()).status, (await view()).statusLabel], ['pending', '待确认']);
  setStatus(ids[0], 'completed');
  assert.deepEqual(
    [(await view()).status, (await view()).statusLabel],
    ['partial', '进行到第 1 步'],
  );
  setStatus(ids[1], 'executing');
  assert.deepEqual([(await view()).status, (await view()).statusLabel], ['executing', '执行中']);
  setStatus(ids[1], 'awaiting_approval');
  setStatus(ids[2], 'rejected');
  assert.deepEqual([(await view()).status, (await view()).statusLabel], ['cancelled', '取消']);
  setStatus(ids[2], 'awaiting_approval');
  setStatus(ids[1], 'failed');
  assert.deepEqual([(await view()).status, (await view()).statusLabel], ['stopped', '停于第 2 步']);
  setStatus(ids[1], 'completed');
  setStatus(ids[2], 'completed');
  assert.deepEqual([(await view()).status, (await view()).statusLabel], ['completed', '完成']);
});

test('★U-04 归组边界：普通提案不判为计划且不受顺序约束；seq 按数值相等归组；触发器运行无计划', async (t) => {
  const { pat, db } = await setupRefScenario(t);
  const { runId } = seedConversationRun(db);
  const capability = capabilityOf(db, 'create_status_event');
  const first = (await serviceOf(pat).createWriteProposal({
    toolName: 'create_status_event',
    capability,
    args: { body: { title: `${PREFIX}普通甲`, scopeType: 'all', note: 'n' } },
    runContext: { runId, actor: 'admin' },
    allowedTools: ['create_status_event'],
  })) as { proposal: { id: number } };
  const second = (await serviceOf(pat).createWriteProposal({
    toolName: 'create_status_event',
    capability,
    args: { body: { title: `${PREFIX}普通乙`, scopeType: 'all', note: 'n' } },
    runContext: { runId, actor: 'admin' },
    origin: { seq: 5, objectTypes: [] },
    allowedTools: ['create_status_event'],
  })) as { proposal: { id: number } };
  const absent = await pat.request('GET', `/api/v1/ai-workbench/runs/${runId}/plan`);
  assert.equal(absent.statusCode, 404);
  assert.equal((absent.json() as { error: { code: string } }).error.code, 'plan_not_found');
  const approved = (await serviceOf(pat).approveProposal(
    second.proposal.id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  )) as { data?: Row };
  assert.equal(approved.data?.status, 'completed', '普通提案不受计划顺序约束');
  const origin0 = JSON.parse(
    String(
      (
        db
          .prepare('SELECT origin FROM ai_workbench_proposals WHERE id = ?')
          .get(first.proposal.id) as Row
      ).origin,
    ),
  ) as Array<Row>;
  assert.equal(origin0[0].tool, 'create_status_event');
  assert.equal(origin0[0].seq, 0);
  const triggerRun = seedConversationRun(db, { source: 'trigger' }).runId;
  await serviceOf(pat).createWriteProposal({
    toolName: 'create_status_event',
    capability,
    args: { body: { title: `${PREFIX}触发甲`, scopeType: 'all', note: 'n' } },
    runContext: { runId: triggerRun, actor: 'admin' },
    allowedTools: ['create_status_event'],
  });
  const triggerPlan = await pat.request('GET', `/api/v1/ai-workbench/runs/${triggerRun}/plan`);
  assert.equal(triggerPlan.statusCode, 404);
  assert.equal((triggerPlan.json() as { error: { code: string } }).error.code, 'plan_not_found');
});

test('★U-04 seq 归组：seq 1 与 seq 50 按数值相等归组，不互相混淆', async (t) => {
  const { pat, db } = await setupRefScenario(t);
  const groupRun = seedConversationRun(db);
  const plan = await createPlan(
    pat,
    groupRun.runId,
    [eventStep('归组甲'), eventStep('归组乙')],
    ['create_status_event', 'create_output'],
    1,
  );
  const step2Id = Number(plan.steps[1].proposal.id);
  db.prepare('UPDATE ai_workbench_proposals SET origin = ? WHERE id = ?').run(
    JSON.stringify([{ tool: 'propose_plan', seq: 50, objectTypes: [] }]),
    step2Id,
  );
  const view = (await serviceOf(pat).getRunPlan(groupRun.runId)) as unknown as {
    seq: number;
    stepCount: number;
  };
  assert.equal(view.seq, 1);
  assert.equal(view.stepCount, 1, 'seq 1 与 seq 50 按数值区分不混淆');
});

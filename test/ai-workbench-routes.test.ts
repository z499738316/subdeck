/*
 * AI 工作台管理端点路由测试（Phase 1 批次 2，T10-04/05/06、T5-06、T8-04）：
 * - 10 端点鉴权矩阵：未登录 401、只读/读写 PAT 403（Cookie-only 登记）；
 * - 管理员会话流程：建/查/列/删 + no-store + 游标分页 + 未注册子路径 JSON 404；
 * - 输入上限与非法游标 → 422 标准错误体；after 越界 → 409 event_cursor_expired；
 * - 发消息错误码映射：conversation 404 / agent 422 / ai_not_configured 422；
 * - SSE：响应头固定、首帧 retry、单帧 run.done（恰 {seq,type,at,data}）、关流；
 * - 事件流连接上限（每运行 5 条）在端口级断言（app.inject 无法保持长连接）。
 * 说明：临时库未配置 AI 三键，发消息在管理员会话下按端口行为返回 422 ai_not_configured，
 * 202 已接受路径由 404/422 映射与运行视图契约覆盖（无真实出站调用）。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3a, createB3aApp, inject, setupAdmin } from './helpers/b3a-app.ts';
import { createPatContext } from './helpers/pat-app.ts';
import {
  insertAccessKey,
  insertAiAggregate,
  insertAiModelResource,
} from './helpers/budget-fixtures.ts';
import { BUDGET_WRITE_TOOL_OPERATIONS } from '../src/modules/ai-workbench/tools/budget-write-schemas.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';

const BASE = '/api/v1/ai-workbench';

/** 10 端点鉴权矩阵（含代表资源 id=1；鉴权先于 handler，资源不存在不影响 401/403）。 */
const ENDPOINTS: Array<[string, string, boolean]> = [
  ['POST', `${BASE}/conversations`, true],
  ['GET', `${BASE}/conversations`, false],
  ['GET', `${BASE}/conversations/1`, false],
  ['DELETE', `${BASE}/conversations/1`, false],
  ['POST', `${BASE}/conversations/1/messages`, true],
  ['GET', `${BASE}/runs`, false],
  ['GET', `${BASE}/runs/1`, false],
  ['GET', `${BASE}/runs/1/events`, false],
  ['GET', `${BASE}/runs/1/tool-calls`, false],
  ['POST', `${BASE}/runs/1/stop`, true],
];

type AdminResult = { statusCode: number; payload: string; headers: Record<string, string> };

type JsonError = {
  error: { code: string; message: string; fieldErrors: unknown[]; requestId: string };
};

function jsonOf(response: AdminResult): ReturnType<typeof JSON.parse> {
  return JSON.parse(response.payload) as ReturnType<typeof JSON.parse>;
}

function errorBody(response: AdminResult): JsonError {
  return jsonOf(response) as JsonError;
}

/** 直接插入运行行（迁移 017 ai_workbench_runs；测试造态用字面量列名）。 */
function insertRun(
  db: { prepare(sql: string): { run(...params: unknown[]): { lastInsertRowid: number | bigint } } },
  status: string,
): number {
  const info = db
    .prepare(
      `INSERT INTO ai_workbench_runs
         (conversation_id, source, agent_id, agent_reason, status, input, title, model,
          started_by, started_at, finished_at, created_at)
       VALUES (NULL, 'conversation', NULL, 'auto', ?, '测试输入', '', 'test-model', 'admin', 100, 200, 100)`,
    )
    .run(status);
  return Number(info.lastInsertRowid);
}

async function makeAdminApp(t: { after(fn: () => unknown): unknown }) {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { cookie } = await setupAdmin(context.app);
  return { ...context, cookie, admin: inject(context.app, cookie) };
}

test('鉴权矩阵：10 端点未登录 401、只读/读写 PAT 403（T10-04）', async (t) => {
  const pat = await createPatContext(t);
  const readonlyToken = await pat.createToken({ name: 'ro', permission: 'readonly' });
  const readwriteToken = await pat.createToken({ name: 'rw', permission: 'readwrite' });
  for (const [method, url, withBody] of ENDPOINTS) {
    const anonymous = await pat.inject(method, url, withBody ? { body: {} } : {});
    assert.equal(anonymous.statusCode, 401, `${method} ${url} 未登录应 401`);
    const ro = await pat.inject(method, url, {
      headers: { authorization: `Bearer ${readonlyToken.token}` },
      ...(withBody ? { body: {} } : {}),
    });
    assert.equal(ro.statusCode, 403, `${method} ${url} 只读 PAT 应 403`);
    const rw = await pat.inject(method, url, {
      headers: { authorization: `Bearer ${readwriteToken.token}` },
      ...(withBody ? { body: {} } : {}),
    });
    assert.equal(rw.statusCode, 403, `${method} ${url} 读写 PAT 应 403`);
  }
});

test('管理员会话流程：建/查/列/删、游标分页、no-store、未注册子路径 404', async (t) => {
  const { app, cookie, admin } = await makeAdminApp(t);
  const created = await admin('POST', `${BASE}/conversations`, { title: '诊断会话' });
  assert.equal(created.statusCode, 201);
  assert.match(String(created.headers['cache-control']), /no-store/);
  const view = jsonOf(created).data;
  assert.equal(view.title, '诊断会话');
  assert.equal(view.status, 'active');
  assert.deepEqual(Object.keys(view).sort(), [
    'createdAt',
    'id',
    'lastMessageAt',
    'status',
    'title',
    'updatedAt',
  ]);
  assert.match(String(created.headers.location ?? ''), new RegExp(`/conversations/${view.id}$`));

  const detail = await admin('GET', `${BASE}/conversations/${view.id}`);
  assert.equal(detail.statusCode, 200);
  assert.equal(jsonOf(detail).data.conversation.id, view.id);
  assert.deepEqual(jsonOf(detail).data.messages, []);

  // 默认标题：缺省 body 或省略 title 都落「新对话」。
  const second = await admin('POST', `${BASE}/conversations`, {});
  assert.equal(second.statusCode, 201);
  assert.equal(jsonOf(second).data.title, '新对话');

  const page1 = await admin('GET', `${BASE}/conversations?limit=1`);
  assert.equal(page1.statusCode, 200);
  assert.equal(jsonOf(page1).data.length, 1);
  const cursor = jsonOf(page1).nextCursor;
  assert.equal(typeof cursor, 'number');
  const page2 = await admin('GET', `${BASE}/conversations?limit=1&cursor=${cursor}`);
  assert.equal(jsonOf(page2).data.length, 1);
  assert.equal(jsonOf(page2).nextCursor, null);

  const removed = await admin('DELETE', `${BASE}/conversations/${view.id}`);
  assert.equal(removed.statusCode, 204);
  assert.match(String(removed.headers['cache-control']), /no-store/);
  const gone = await admin('GET', `${BASE}/conversations/${view.id}`);
  assert.equal(gone.statusCode, 404);
  assert.equal(errorBody(gone).error.code, 'not_found');
  const goneAgain = await admin('DELETE', `${BASE}/conversations/${view.id}`);
  assert.equal(goneAgain.statusCode, 404, '删除与不存在同码，不区分已删除（T10-06）');

  // 未注册子路径走标准 JSON 404（无 SPA fallback）。
  const missing = await app.inject({ method: 'GET', url: `${BASE}/other`, headers: { cookie } });
  assert.equal(missing.statusCode, 404);
  assert.equal(JSON.parse(missing.payload).error.code, 'not_found');
});

test('会话/运行查询参数校验：limit/cursor/status/conversationId 非法 → 422 标准错误体', async (t) => {
  const { admin } = await makeAdminApp(t);
  const cases: Array<[string, string]> = [
    ['GET', `${BASE}/conversations?limit=101`],
    ['GET', `${BASE}/conversations?limit=0`],
    ['GET', `${BASE}/conversations?cursor=-1`],
    ['GET', `${BASE}/conversations?cursor=abc`],
    ['GET', `${BASE}/runs?limit=101`],
    ['GET', `${BASE}/runs?cursor=-1`],
    ['GET', `${BASE}/runs?status=nope`],
    ['GET', `${BASE}/runs?conversationId=0`],
    ['GET', `${BASE}/runs/1/events?after=-1`],
    ['GET', `${BASE}/runs/1/events?after=abc`],
    ['GET', `${BASE}/runs/1/tool-calls?limit=101`],
    ['GET', `${BASE}/runs/1/tool-calls?cursor=-1`],
  ];
  for (const [method, url] of cases) {
    const response = await admin(method, url);
    assert.equal(response.statusCode, 422, `${url} 应 422`);
    const body = errorBody(response);
    assert.equal(body.error.code, 'validation_failed');
    assert.ok(Array.isArray(body.error.fieldErrors), 'fieldErrors 恒数组');
    assert.equal(typeof body.error.requestId, 'string');
  }
  const title = await admin('POST', `${BASE}/conversations`, { title: 'x'.repeat(201) });
  assert.equal(title.statusCode, 422);
  assert.equal(errorBody(title).error.code, 'validation_failed');
});

test('发消息错误映射：会话 404 / 未配置 AI 422 / 未知角色 422（T10-06）', async (t) => {
  const { admin } = await makeAdminApp(t);
  const missing = await admin('POST', `${BASE}/conversations/999/messages`, {
    content: '现状如何',
  });
  assert.equal(missing.statusCode, 404);
  assert.equal(errorBody(missing).error.code, 'not_found');

  const created = await admin('POST', `${BASE}/conversations`, { title: '发消息' });
  const id = jsonOf(created).data.id as number;
  const unconfigured = await admin('POST', `${BASE}/conversations/${id}/messages`, {
    content: '现状如何',
  });
  assert.equal(unconfigured.statusCode, 422);
  assert.equal(errorBody(unconfigured).error.code, 'ai_not_configured');

  const unknownAgent = await admin('POST', `${BASE}/conversations/${id}/messages`, {
    content: '现状如何',
    agent: '不存在的角色',
  });
  assert.equal(unknownAgent.statusCode, 422);
  assert.equal(errorBody(unknownAgent).error.code, 'agent_not_found');

  const empty = await admin('POST', `${BASE}/conversations/${id}/messages`, { content: '' });
  assert.equal(empty.statusCode, 422);
  const tooLong = await admin('POST', `${BASE}/conversations/${id}/messages`, {
    content: 'x'.repeat(64001),
  });
  assert.equal(tooLong.statusCode, 422);
});

test('运行列表/详情/工具调用：空态、404、状态过滤与视图字段', async (t) => {
  const { db, admin } = await makeAdminApp(t);
  const emptyList = await admin('GET', `${BASE}/runs`);
  assert.equal(emptyList.statusCode, 200);
  assert.deepEqual(jsonOf(emptyList), { data: [], nextCursor: null });

  const missingRun = await admin('GET', `${BASE}/runs/1`);
  assert.equal(missingRun.statusCode, 404);
  const missingToolCalls = await admin('GET', `${BASE}/runs/1/tool-calls`);
  assert.equal(missingToolCalls.statusCode, 404);

  const runId = insertRun(db, 'completed');
  const detail = await admin('GET', `${BASE}/runs/${runId}`);
  assert.equal(detail.statusCode, 200);
  assert.match(String(detail.headers['cache-control']), /no-store/);
  const run = jsonOf(detail).data;
  assert.equal(run.id, runId);
  assert.equal(run.status, 'completed');
  assert.equal(run.statusLabel, '完成');
  assert.equal(run.input, '测试输入');
  assert.equal(run.source, 'conversation');
  assert.deepEqual(Object.keys(run.usage).sort(), [
    'cost',
    'inputTokens',
    'model',
    'outputTokens',
    'rounds',
    'toolCalls',
  ]);
  const listed = await admin('GET', `${BASE}/runs?status=completed`);
  assert.equal(jsonOf(listed).data.length, 1);
  const runningOnly = await admin('GET', `${BASE}/runs?status=running`);
  assert.deepEqual(jsonOf(runningOnly).data, []);
  const byConversation = await admin('GET', `${BASE}/runs?conversationId=1`);
  assert.deepEqual(jsonOf(byConversation).data, []);

  const toolCalls = await admin('GET', `${BASE}/runs/${runId}/tool-calls`);
  assert.equal(toolCalls.statusCode, 200);
  assert.deepEqual(jsonOf(toolCalls), { data: [], nextCursor: null });
});

/** 已完成运行（无事件）的流响应：retry 头 + 恰一帧 run.done。 */
function assertDoneStream(payload: string) {
  const RETRY = 'retry: 60000\n\n';
  assert.ok(payload.startsWith(RETRY), '首帧固定 retry 提示');
  const frames = payload
    .slice(RETRY.length)
    .split('\n\n')
    .filter((part) => part !== '');
  assert.equal(frames.length, 1, '已完成运行恰一帧 run.done 后关流');
  const lines = frames[0].split('\n');
  assert.equal(lines[0], 'id: 0');
  assert.equal(lines[1], 'event: run.done');
  assert.match(lines[2], /^data: /);
  const event = JSON.parse(lines[2].slice('data: '.length)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(event).sort(), ['at', 'data', 'seq', 'type']);
  assert.equal(event.type, 'run.done');
}

test('SSE：404 / after 越界 409 / 已完成运行 retry+run.done 单帧与响应头', async (t) => {
  const { app, db, cookie } = await makeAdminApp(t);
  const headers = { cookie };
  const missing = await app.inject({ method: 'GET', url: `${BASE}/runs/999/events`, headers });
  assert.equal(missing.statusCode, 404);
  assert.equal(JSON.parse(missing.payload).error.code, 'not_found');

  const runId = insertRun(db, 'completed');

  const expired = await app.inject({
    method: 'GET',
    url: `${BASE}/runs/${runId}/events?after=5`,
    headers,
  });
  assert.equal(expired.statusCode, 409, 'after 大于最大序号应 409（T10-05）');
  assert.equal(JSON.parse(expired.payload).error.code, 'event_cursor_expired');

  const stream = await app.inject({
    method: 'GET',
    url: `${BASE}/runs/${runId}/events?after=0`,
    headers,
  });
  assert.equal(stream.statusCode, 200);
  assert.match(String(stream.headers['content-type']), /^text\/event-stream/);
  assert.equal(stream.headers['cache-control'], 'no-store');
  assert.equal(stream.headers['x-accel-buffering'], 'no');
  assert.equal(stream.headers.connection, 'keep-alive');
  assertDoneStream(stream.payload);
});

test('SSE 断点续传：Last-Event-ID 头等价、非法头 422、query after 优先（T10-05）', async (t) => {
  const { app, db, cookie } = await makeAdminApp(t);
  const runId = insertRun(db, 'completed');
  // Last-Event-ID 头与 query 等价。
  const viaHeader = await app.inject({
    method: 'GET',
    url: `${BASE}/runs/${runId}/events`,
    headers: { cookie, 'last-event-id': '0' },
  });
  assert.equal(viaHeader.statusCode, 200);
  assertDoneStream(viaHeader.payload);
  // 非法头 422 标准错误体。
  const badHeader = await app.inject({
    method: 'GET',
    url: `${BASE}/runs/${runId}/events`,
    headers: { cookie, 'last-event-id': 'abc' },
  });
  assert.equal(badHeader.statusCode, 422);
  assert.equal(JSON.parse(badHeader.payload).error.code, 'validation_failed');
  // query after 存在时优先于头：越界 query 触发 409。
  const queryWins = await app.inject({
    method: 'GET',
    url: `${BASE}/runs/${runId}/events?after=5`,
    headers: { cookie, 'last-event-id': '0' },
  });
  assert.equal(queryWins.statusCode, 409);
  assert.equal(JSON.parse(queryWins.payload).error.code, 'event_cursor_expired');
});

test('SSE 连接上限与心跳登记：端口级 5/6 条边界（T5-06）', async (t) => {
  const { db, app } = await makeAdminApp(t);
  const runId = insertRun(db, 'running');
  const service = app.services?.aiWorkbench;
  assert.ok(service, '组合根应暴露 aiWorkbench 服务');
  const handles: Array<{ close(): void }> = [];
  for (let index = 0; index < 5; index += 1) {
    const opened = service.openEventStream(
      runId,
      0,
      () => {},
      () => {},
    );
    assert.ok(!('error' in opened), `第 ${index + 1} 条流应建立`);
    handles.push(opened);
  }
  assert.equal(service.runtimeStats().streams, 5);
  const sixth = service.openEventStream(
    runId,
    0,
    () => {},
    () => {},
  );
  assert.ok('error' in sixth && sixth.error === 'run_stream_limit', '第 6 条流应被拒');
  handles[0]?.close();
  const retry = service.openEventStream(
    runId,
    0,
    () => {},
    () => {},
  );
  assert.ok(!('error' in retry), '关闭一条后应可再建');
  retry.close();
  for (const handle of handles) handle.close();
  assert.equal(service.runtimeStats().streams, 0);
});

test('中止运行：不存在 404、终态 409 run_not_active、运行中 200 stopped', async (t) => {
  const { db, admin } = await makeAdminApp(t);
  const missing = await admin('POST', `${BASE}/runs/999/stop`, {});
  assert.equal(missing.statusCode, 404);
  assert.equal(errorBody(missing).error.code, 'not_found');

  const finished = insertRun(db, 'completed');
  const notActive = await admin('POST', `${BASE}/runs/${finished}/stop`, {});
  assert.equal(notActive.statusCode, 409);
  assert.equal(errorBody(notActive).error.code, 'run_not_active');

  const running = insertRun(db, 'running');
  const stopped = await admin('POST', `${BASE}/runs/${running}/stop`, {});
  assert.equal(stopped.statusCode, 200);
  assert.match(String(stopped.headers['cache-control']), /no-store/);
  assert.deepEqual(jsonOf(stopped), { data: { status: 'stopped' } });
  const again = await admin('POST', `${BASE}/runs/${running}/stop`, {});
  assert.equal(again.statusCode, 409);
  assert.equal(errorBody(again).error.code, 'run_not_active');
});

function seedNestedProposalTargets(db: {
  prepare(sql: string): { run(...params: unknown[]): unknown };
}): void {
  db.prepare(
    `INSERT INTO aggregates (id, slug, name, collection, enabled, revision, created_at, updated_at,
       kind, config, hidden)
     VALUES (3, 'agg-b4-nested', '主聚合', 'col-3', 1, 4, '1000', '1000', 'substore', '{}', 0)`,
  ).run();
  db.prepare(
    "INSERT INTO subscription_states (name, enabled, updated_at) VALUES ('嵌套测试订阅', 1, '1000')",
  ).run();
}

function proposalCapability(method: string, path: string, operationId: string, elevated: number) {
  return {
    risk: 'write' as const,
    elevated,
    schema_hash: 'hash-1',
    method,
    path,
    operation_id: operationId,
  };
}

async function createNestedProposal(
  service: AiWorkbenchPort,
  input: Parameters<AiWorkbenchPort['createWriteProposal']>[0],
): Promise<number> {
  const created = (await service.createWriteProposal(input)) as { proposal: { id: number } };
  return created.proposal.id;
}

function nestedRow(rows: Array<Record<string, unknown>>, id: number): Record<string, unknown> {
  const row = rows.find((item) => item.id === id);
  assert.ok(row, `列表应含提案 ${id}`);
  return row;
}

/** 真实嵌套提案（toggle diff before/after、budget payload.body.budget 与 subscription 字符串 id）。 */
async function createThreeNestedProposals(service: AiWorkbenchPort): Promise<number[]> {
  const actor = { runId: 0, actor: 'admin' };
  const toggleId = await createNestedProposal(service, {
    toolName: 'toggle_aggregate',
    capability: proposalCapability(
      'PUT',
      '/api/v1/aggregates/:id/enabled',
      'aggregateSetEnabled',
      1,
    ),
    args: { id: 3, expectedRevision: 4, enabled: false },
    runContext: actor,
  });
  const budgetId = await createNestedProposal(service, {
    toolName: 'update_aggregate_budget',
    capability: proposalCapability(
      'PUT',
      '/api/v1/aggregates/:id/ai-budget',
      'aggregateAiBudgetUpdate',
      1,
    ),
    args: { id: 3, body: { budget: { enabled: true, dailyTokens: 100, monthlyTokens: 1000 } } },
    runContext: actor,
  });
  const subId = await createNestedProposal(service, {
    toolName: 'update_subscription',
    capability: proposalCapability('PUT', '/api/v1/subscriptions/:id', 'subscriptionsUpdate', 0),
    // P1-2 跟随：tag 为字符串数组（契约 SUBSCRIPTION_UPDATE 的 TAG_LIST）；tags 无实现。
    args: { id: '1', body: { remark: '嵌套测试备注', tag: ['a', 'b'] } },
    runContext: actor,
  });
  return [toggleId, budgetId, subId];
}

test('提案 HTTP：真实嵌套 payload/diff 列表与详情 200（P1-2 修复回归）', async (t) => {
  const { db, admin, app } = await makeAdminApp(t);
  const service = app.services?.aiWorkbench;
  assert.ok(service, '组合根应暴露 aiWorkbench 服务');
  seedNestedProposalTargets(db);
  const [toggleId, budgetId, subId] = await createThreeNestedProposals(service);
  const list = await admin('GET', `${BASE}/proposals`);
  assert.equal(list.statusCode, 200, list.payload);
  const rows = jsonOf(list).data as Array<Record<string, unknown>>;
  const toggleRow = nestedRow(rows, toggleId);
  assert.deepEqual(toggleRow.diff, { before: { enabled: true }, after: { enabled: false } });
  assert.deepEqual(toggleRow.payload, { id: 3, expectedRevision: 4, enabled: false });
  const budgetRow = nestedRow(rows, budgetId);
  assert.deepEqual(
    (budgetRow.payload as { body?: { budget?: { dailyTokens?: number } } }).body?.budget
      ?.dailyTokens,
    100,
  );
  assert.deepEqual(
    (budgetRow.diff as { budget?: { dailyTokens?: number } }).budget?.dailyTokens,
    100,
  );
  const subRow = nestedRow(rows, subId);
  assert.deepEqual(subRow.diff, { fields: ['remark', 'tag'] });
  assert.deepEqual(subRow.payload, { id: '1', body: { remark: '嵌套测试备注', tag: ['a', 'b'] } });
  for (const id of [toggleId, budgetId, subId]) {
    const detail = await admin('GET', `${BASE}/proposals/${id}`);
    assert.equal(detail.statusCode, 200, detail.payload);
    const listed = nestedRow(rows, id);
    const data = jsonOf(detail).data as Record<string, unknown>;
    assert.deepEqual(data.payload, listed.payload);
    assert.deepEqual(data.diff, listed.diff);
  }
});

function seedThreeDomainProposalTargets(db: {
  prepare(sql: string): { run(...params: unknown[]): unknown };
}): { aggregateId: number; keyId: number; customRole: number } {
  const resourceId = insertAiModelResource(db as never, {
    name: 'aiwb-routes-budget-res',
    models: [{ model: 'm1', mappings: ['m1'], type: 'chat', enabled: true }],
  });
  const aggregateId = insertAiAggregate(db as never, {
    name: 'aiwb-routes-budget-agg',
    config: {
      mode: 'primary_backup',
      targets: [{ resourceId, model: 'm1', type: 'chat', mapping: 'm1', priority: 10, weight: 10 }],
    },
  });
  const keyId = insertAccessKey(db as never, aggregateId, { name: 'routes-key' });
  const customRole = Number(
    (
      db
        .prepare(
          `INSERT INTO ai_workbench_agents
          (name, builtin, system_prompt, budget_policy, enabled, revision, created_at, updated_at)
         VALUES ('aiwb-routes-budget-role', 0, '提示词', '{"rounds":8}', 1, 1, 1000, 1000)`,
        )
        .run() as { lastInsertRowid: number | bigint }
    ).lastInsertRowid,
  );
  return { aggregateId, keyId, customRole };
}

function budgetProposalCapability(toolName: keyof typeof BUDGET_WRITE_TOOL_OPERATIONS) {
  const op = BUDGET_WRITE_TOOL_OPERATIONS[toolName];
  return {
    risk: 'write' as const,
    elevated: 1,
    schema_hash: 'routes-hash',
    method: op.method,
    path: op.path,
    operation_id: op.operationId,
  };
}

function threeDomainProposalCases(
  aggregateId: number,
  keyId: number,
  customRole: number,
): Array<{
  toolName: keyof typeof BUDGET_WRITE_TOOL_OPERATIONS;
  args: Record<string, unknown>;
  expectPayload: Record<string, unknown>;
}> {
  return [
    {
      toolName: 'update_aggregate_key_limits',
      args: {
        aggregateId,
        accessId: keyId,
        body: { quota: { enabled: true, rpm: 60, tpm: 1000, concurrency: 5 } },
      },
      expectPayload: { aggregateId, accessId: keyId },
    },
    {
      toolName: 'toggle_aggregate_key',
      args: { aggregateId, accessId: keyId, enabled: false },
      expectPayload: { aggregateId, accessId: keyId, enabled: false },
    },
    {
      toolName: 'update_role_budget',
      args: { agentId: customRole, body: { dailyTokens: 5000 } },
      expectPayload: { agentId: customRole },
    },
  ];
}

async function assertProposalDetailHttp(
  service: unknown,
  admin: (
    method: string,
    url: string,
    body?: unknown,
  ) => Promise<{
    statusCode: number;
    payload: string;
    headers: Record<string, string>;
  }>,
  item: {
    toolName: keyof typeof BUDGET_WRITE_TOOL_OPERATIONS;
    args: Record<string, unknown>;
    expectPayload: Record<string, unknown>;
  },
): Promise<void> {
  const created = (await (
    service as unknown as {
      createWriteProposal(
        input: Record<string, unknown>,
      ): Promise<{ proposal: Record<string, unknown> }>;
    }
  ).createWriteProposal({
    toolName: item.toolName,
    capability: budgetProposalCapability(item.toolName),
    args: item.args,
    runContext: { runId: 0, actor: 'admin' },
  })) as { proposal: Record<string, unknown> };
  const id = Number(created.proposal.id);
  assert.ok(Number.isInteger(id) && id > 0, item.toolName);
  const detail = await admin('GET', `${BASE}/proposals/${id}`);
  assert.equal(detail.statusCode, 200, `${item.toolName} ${detail.payload}`);
  assert.match(String(detail.headers['cache-control']), /no-store/);
  const data = jsonOf(detail).data as Record<string, unknown>;
  assert.equal(data.id, id);
  assert.equal(data.toolName, item.toolName);
  const payload = data.payload as Record<string, unknown>;
  for (const [key, value] of Object.entries(item.expectPayload)) {
    assert.deepEqual(payload[key], value, `${item.toolName} payload.${key}`);
  }
  assert.ok(data.diff && typeof data.diff === 'object', `${item.toolName} 详情含 diff`);
}

test('提案 HTTP：密钥限额/启停/角色三域提案详情真实 GET 200（9.6-5b 回归）', async (t) => {
  const { db, admin, app } = await makeAdminApp(t);
  const service = app.services?.aiWorkbench;
  assert.ok(service, '组合根应暴露 aiWorkbench 服务');
  const ids = seedThreeDomainProposalTargets(db);
  for (const item of threeDomainProposalCases(ids.aggregateId, ids.keyId, ids.customRole)) {
    await assertProposalDetailHttp(service, admin, item);
  }
});

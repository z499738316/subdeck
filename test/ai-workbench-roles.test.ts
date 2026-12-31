/*
 * AI 工作台角色名单与能力列表新字段（Phase 1 批次 4，S2/S3/R1）：
 * - GET /api/v1/ai-workbench/roles：只读角色名单（启用角色名，与角色表一致）；
 * - 能力列表补管理员覆盖列 descriptionOverride（null=未覆盖）与 roleVisibility
 *   （解析失败回落 []，默认无角色可达），PATCH 覆盖后列表如实回读；
 * - get_ai_usage 工具入参范围不含 workbench（T20-02：路由枚举放开不连带工具入参）；
 * - 提案列表筛选 conversationId/runId（路由层）：正反用例与非法值 422。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { closeB3a, createB3aApp, inject, setupAdmin } from './helpers/b3a-app.ts';
import { TOOL_INPUT_SCHEMAS } from '../src/modules/ai-workbench/tools/schemas.js';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';

const BASE = '/api/v1/ai-workbench';

type AdminResult = { statusCode: number; payload: string; headers: Record<string, string> };

type JsonRow = Record<string, unknown>;

function jsonOf(response: AdminResult): ReturnType<typeof JSON.parse> {
  return JSON.parse(response.payload) as ReturnType<typeof JSON.parse>;
}

async function makeAdminApp(t: { after(fn: () => unknown): unknown }) {
  const context = await createB3aApp();
  t.after(() => closeB3a(context));
  const { cookie } = await setupAdmin(context.app);
  return { ...context, cookie, admin: inject(context.app, cookie) };
}

test('T20-02：get_ai_usage 工具入参范围不含 workbench（与路由枚举解耦）', () => {
  const schema = TOOL_INPUT_SCHEMAS.get_ai_usage as {
    properties: { scope: { enum: string[] } };
  };
  assert.deepEqual(schema.properties.scope.enum, ['aggregate', 'model']);
});

test('角色管理列表：管理员可读全字段、含停用角色、按 id 升序、无 description、no-store', async (t) => {
  const { db, admin } = await makeAdminApp(t);
  const res = await admin('GET', `${BASE}/roles`);
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['cache-control']), /no-store/);
  const data = jsonOf(res).data as { roles: JsonRow[] };
  assert.ok(data.roles.length >= 6, '迁移 017 预置内置六角色');
  const expectedKeys = [
    'budgetPolicy',
    'builtin',
    'createdAt',
    'enabled',
    'id',
    'modelOverride',
    'name',
    'revision',
    'systemPrompt',
    'toolPolicy',
    'updatedAt',
  ];
  for (const role of data.roles) {
    assert.deepEqual(Object.keys(role).sort(), expectedKeys);
    assert.equal(Object.hasOwn(role, 'description'), false, '移除未填充的 description');
  }
  const ids = data.roles.map((role) => Number(role.id));
  assert.deepEqual(
    ids,
    [...ids].sort((a, b) => a - b),
    '按 id 升序',
  );
  // 停用一个角色后仍出现在管理列表，仅 enabled=false。
  db.prepare('UPDATE ai_workbench_agents SET enabled = 0 WHERE name = ?').run('通用助手');
  const after = await admin('GET', `${BASE}/roles`);
  const generic = (jsonOf(after).data as { roles: JsonRow[] }).roles.find(
    (role) => role.name === '通用助手',
  );
  assert.ok(generic, '停用角色仍出现在管理列表');
  assert.equal(generic.enabled, false);
});

test('能力列表：行含 descriptionOverride/roleVisibility 覆盖列；覆盖后如实回读', async (t) => {
  const { app, db, admin } = await makeAdminApp(t);
  // 与 ai-workbench-capabilities.test.ts 同一启动同步入口（buildApp 不做落库）。
  syncCapabilitiesFromManifest({ entries: capabilityManifestEntries(app.routeManifest), db });
  const list = await admin('GET', `${BASE}/capabilities`);
  assert.equal(list.statusCode, 200);
  const rows = jsonOf(list).data as JsonRow[];
  assert.ok(rows.length > 0, '启动扫描后能力表非空');
  for (const row of rows) {
    assert.deepEqual(
      Object.keys(row).sort(),
      [
        'descriptionOverride',
        'description',
        'enabled',
        'elevated',
        'method',
        'operationId',
        'path',
        'risk',
        'roleVisibility',
        'source',
        'stale',
        'toolName',
        'updatedAt',
      ].sort(),
      '能力行字段集合封闭（批次 4 起含覆盖列）',
    );
    assert.equal(row.descriptionOverride, null, '初始未覆盖');
    assert.deepEqual(row.roleVisibility, [], '初始无角色可达（写能力 fail-closed 口径）');
  }
  const target = String(rows[0].toolName);
  const patched = await admin('PATCH', `${BASE}/capabilities/${target}`, {
    enabled: true,
    roleVisibility: ['值班诊断员', '预算管家'],
    descriptionOverride: '覆盖后的描述文本，长度超过二十个字符以满足校验要求',
  });
  assert.equal(patched.statusCode, 200, patched.payload);
  const after = await admin('GET', `${BASE}/capabilities`);
  const row = (jsonOf(after).data as JsonRow[]).find((item) => item.toolName === target);
  assert.ok(row);
  assert.deepEqual(row.roleVisibility, ['值班诊断员', '预算管家']);
  assert.equal(row.descriptionOverride, '覆盖后的描述文本，长度超过二十个字符以满足校验要求');
});

/** 提案筛选造态：插入两个运行（会话内 / 无会话；字面量列名，迁移 017/018）。 */
function insertFilterRuns(
  db: Awaited<ReturnType<typeof makeAdminApp>>['db'],
  conversationId: number,
  now: number,
): { runA: number; runB: number } {
  const insert = db.prepare(
    `INSERT INTO ai_workbench_runs
       (conversation_id, source, agent_id, agent_reason, status, input, title, model,
        started_by, started_at, created_at)
     VALUES (?, 'conversation', NULL, 'auto', 'completed', '输入', '', 'm', 'admin', ?, ?)`,
  );
  const runA = Number(insert.run(conversationId, now, now).lastInsertRowid);
  const runB = Number(insert.run(null, now, now).lastInsertRowid);
  return { runA, runB };
}

/** 提案筛选造态：按 (run, conversation) 计划插入提案行，返回 id 列表（编号 PB-9x0001）。 */
function insertFilterProposals(
  db: Awaited<ReturnType<typeof makeAdminApp>>['db'],
  plans: Array<{ run: number | null; conversation: number | null }>,
  now: number,
): number[] {
  const insert = db.prepare(
    `INSERT INTO ai_workbench_proposals
       (number_text, run_id, conversation_id, tool_name, operation_id, method, path,
        title, payload, created_at)
     VALUES (?, ?, ?, 'toggle_aggregate', 'aggregateSetEnabled', 'PUT',
             '/api/v1/aggregates/:id', '提案标题', '{}', ?)`,
  );
  const ids: number[] = [];
  for (const [index, plan] of plans.entries()) {
    const info = insert.run(`PB-9${index}0001`, plan.run, plan.conversation, now + index);
    ids.push(Number(info.lastInsertRowid));
  }
  return ids;
}

/** 断言辅助：GET /proposals 后返回按 id 升序的行 id（内含 200 断言）。 */
async function proposalIdsOf(
  admin: Awaited<ReturnType<typeof makeAdminApp>>['admin'],
  url: string,
): Promise<number[]> {
  const res = await admin('GET', url);
  assert.equal(res.statusCode, 200);
  return (jsonOf(res).data as Array<JsonRow>).map((row) => Number(row.id)).sort((a, b) => a - b);
}

/** 非法值负向用例：runId/conversationId 非法值一律 422 + validation_failed。 */
async function assertInvalidProposalFilters422(
  admin: Awaited<ReturnType<typeof makeAdminApp>>['admin'],
): Promise<void> {
  for (const url of [
    `${BASE}/proposals?runId=0`,
    `${BASE}/proposals?runId=abc`,
    `${BASE}/proposals?runId=-1`,
    `${BASE}/proposals?conversationId=0`,
    `${BASE}/proposals?conversationId=nope`,
  ]) {
    const res = await admin('GET', url);
    assert.equal(res.statusCode, 422, `${url} 应 422`);
    assert.equal(jsonOf(res).error.code, 'validation_failed');
  }
}

/** 提案列表造态：插入会话/运行/提案行（字面量列名，迁移 017/018）。 */
test('提案列表筛选：conversationId/runId 正反用例与非法值 422', async (t) => {
  const { db, admin } = await makeAdminApp(t);
  const now = Date.now();
  const conversation = db
    .prepare(
      'INSERT INTO ai_workbench_conversations (title, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?)',
    )
    .run('筛选会话', now, now, now);
  const conversationId = Number(conversation.lastInsertRowid);
  const { runA, runB } = insertFilterRuns(db, conversationId, now);
  const ids = insertFilterProposals(
    db,
    [
      { run: runA, conversation: conversationId },
      { run: runA, conversation: null },
      { run: runB, conversation: conversationId },
    ],
    now,
  );

  const all = await admin('GET', `${BASE}/proposals?limit=20`);
  assert.equal(all.statusCode, 200);
  assert.equal((jsonOf(all).data as JsonRow[]).length, 3, '无筛选返回全部');

  assert.deepEqual(
    await proposalIdsOf(admin, `${BASE}/proposals?runId=${runA}&limit=20`),
    [ids[0], ids[1]].sort((a, b) => a - b),
    'runId 筛选只留该运行',
  );
  assert.deepEqual(
    await proposalIdsOf(admin, `${BASE}/proposals?conversationId=${conversationId}&limit=20`),
    [ids[0], ids[2]].sort((a, b) => a - b),
    'conversationId 筛选',
  );
  assert.deepEqual(
    await proposalIdsOf(
      admin,
      `${BASE}/proposals?conversationId=${conversationId}&runId=${runA}&limit=20`,
    ),
    [ids[0]],
    '组合筛选取交集',
  );
  assert.deepEqual(
    await proposalIdsOf(admin, `${BASE}/proposals?runId=${runB}&conversationId=${conversationId}`),
    [ids[2]],
    'runB×会话交集恰为该行',
  );
  const empty = await admin('GET', `${BASE}/proposals?runId=999999`);
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(jsonOf(empty).data, [], '不存在的 runId 空列表');

  await assertInvalidProposalFilters422(admin);
});

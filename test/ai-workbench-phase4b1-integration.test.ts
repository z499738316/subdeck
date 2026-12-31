/*
 * Phase 4 批 1 集成用例：
 * - 3 条配置时光机只读路由 HTTP 矩阵：匿名 401 / 两种 PAT 403 + 拒绝审计 / 管理员 200 /
 *   no-store / 非法入参 422 / HTTP 响应与工具结果逐字段相等；
 * - 能力注册：3 个只读工具首落库启用/route/GET/read；例外恰 11 条精确三元组；
 *   角色同步把「含 7 个取证工具」识别为已知旧值并追加 3 个配置只读工具，不改自定义；
 * - 回滚工具无人值守双层拒绝（分发器 + 提案创建）；
 * - AC-16 真实渲染：资源回滚后 profile rule-provider 与 TVBox 输出反映新内容，缓存一致，
 *   无 5xx / 异常日志；
 * 临时 DATA_DIR（前缀 subdeck-aiwb-p4b1-），用后清理。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';
import { createB3bApp, closeB3b, json } from './helpers/b3b-app.ts';
import { seedAggregate, seedResource } from './helpers/b3b-seed.ts';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import { AI_WORKBENCH_CAPABILITY_EXCEPTIONS } from '../src/modules/ai-workbench/declaration-rules.js';
import { WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/write-schemas.js';
import { TOOL_NAMES as READ_TOOL_NAMES } from '../src/modules/ai-workbench/tools/schemas.js';
import {
  FORENSICS_BUILTIN_ROLE_SEEDS,
  syncForensicsBuiltinRoles,
} from '../src/modules/ai-workbench/forensics/role-sync.js';
import { FORENSICS_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/tool-names.js';
import { SEARCH_KNOWLEDGE_TOOL } from '../src/modules/ai-workbench/forensics/role-sync.js';
import { CONFIG_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/config-tool-names.js';
import { CLIENT_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/client-tool-names.js';
import { CHAOS_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/chaos-tool-names.js';
import { BUDGET_READ_TOOL_NAMES } from '../src/modules/ai-workbench/budget/tool-names.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { ToolDispatchError } from '../src/modules/ai-workbench/tools/types.js';
import { aggregateProviderKey } from '../src/shared/aggregate-provider-key.js';
import type { AiWorkbenchPort } from '../src/modules/ai-workbench/service.js';
import type { PlatformDatabase } from '../src/types/db.js';

const PREFIX = 'aiwb-p4b1-';
const ACTOR = { username: 'admin', ip: '127.0.0.1', requestId: 'req-p4b1-int' };

function auditRows(db: PlatformDatabase, action: string): Array<Record<string, unknown>> {
  return db
    .prepare('SELECT * FROM audit_logs WHERE action = ? ORDER BY id ASC')
    .all(action) as Array<Record<string, unknown>>;
}

type PatCtx = Awaited<ReturnType<typeof createPatContext>>;

interface PatRouteFixture {
  readonlyToken: string;
  readwriteToken: string;
  rulesId: number;
  paths: string[];
}

async function seedPatRouteFixture(pat: PatCtx): Promise<PatRouteFixture> {
  const readonlyToken = (await pat.createToken({ name: 'ro', permission: 'readonly' })).token;
  const readwriteToken = (await pat.createToken({ name: 'rw', permission: 'readwrite' })).token;
  const rulesId = seedResource(pat.db, {
    name: `${PREFIX}路由规则`,
    kind: 'rules',
    content: 'DOMAIN,route.example.test,PROXY\n',
  });
  seedAggregate(pat.db, {
    slug: `${PREFIX}route-agg`,
    name: `${PREFIX}路由聚合`,
    kind: 'rules',
    rule_ids: JSON.stringify([rulesId]),
    config: JSON.stringify({ ruleType: 'proxy' }),
  });
  const paths = [
    '/api/v1/ai-workbench/forensics/config-changes?range=24h',
    `/api/v1/ai-workbench/forensics/config-impact?objectType=resource&id=${rulesId}`,
    '/api/v1/ai-workbench/forensics/config-diff?objectType=resource&id=9999&fromVersionNo=1&toVersionNo=2',
  ];
  return { readonlyToken, readwriteToken, rulesId, paths };
}

async function assertPatMatrix(pat: PatCtx, fixture: PatRouteFixture): Promise<void> {
  for (const url of fixture.paths) {
    const anonymous = await pat.inject('GET', url);
    assert.equal(anonymous.statusCode, 401, `${url} 匿名 401`);
    const ro = await pat.inject('GET', url, {
      headers: { authorization: `Bearer ${fixture.readonlyToken}` },
    });
    assert.equal(ro.statusCode, 403, `${url} 只读 PAT 403`);
    const rw = await pat.inject('GET', url, {
      headers: { authorization: `Bearer ${fixture.readwriteToken}` },
    });
    assertEquals(rw.statusCode, 403, `${url} 读写 PAT 403`);
    const admin = await pat.request('GET', url);
    assert.equal(admin.statusCode, 200, `${url} 管理员 200：${admin.payload}`);
    assert.match(String(admin.headers['cache-control'] || ''), /no-store/);
  }
  const denied = auditRows(pat.db, 'pat.write_denied').filter(
    (row) => JSON.parse(String(row.detail)).reason === 'cookie_only',
  );
  for (const url of fixture.paths) {
    const pathname = url.split('?')[0];
    assert.ok(
      denied.some((row) => JSON.parse(String(row.detail)).path === pathname),
      `${pathname} 写拒绝审计`,
    );
  }
}

async function assertBadRequests(pat: PatCtx): Promise<void> {
  for (const url of [
    '/api/v1/ai-workbench/forensics/config-changes?range=bad',
    '/api/v1/ai-workbench/forensics/config-changes?range=24h&sql=select',
    '/api/v1/ai-workbench/forensics/config-changes?range=24h&objectType=resource',
    '/api/v1/ai-workbench/forensics/config-impact?objectType=resource&id=0',
    '/api/v1/ai-workbench/forensics/config-diff?objectType=resource&id=1&fromVersionNo=2&toVersionNo=1',
  ]) {
    const bad = await pat.request('GET', url);
    assert.equal(bad.statusCode, 422, `${url} 422（实际 ${bad.statusCode}）`);
  }
}

async function assertHttpMatchesTool(pat: PatCtx, rulesId: number): Promise<void> {
  const services = pat.app.services as unknown as { aiWorkbench: AiWorkbenchPort };
  const viaHttp = await pat.request(
    'GET',
    `/api/v1/ai-workbench/forensics/config-impact?objectType=resource&id=${rulesId}`,
  );
  const viaTool = services.aiWorkbench.runForensicsTool('analyze_config_impact', {
    objectType: 'resource',
    id: rulesId,
  });
  assert.deepEqual(json(viaHttp).data, viaTool);
}

test('AC-03/AC-07：3 条配置只读路由 Cookie-only 矩阵、no-store、422 与 HTTP=工具结果', async (t) => {
  const pat = await createPatContext(t);
  const fixture = await seedPatRouteFixture(pat);
  await assertPatMatrix(pat, fixture);
  await assertBadRequests(pat);
  await assertHttpMatchesTool(pat, fixture.rulesId);
});

function assertEquals(actual: unknown, expected: unknown, message: string): void {
  assert.equal(actual, expected, message);
}

function assertToolCountsAndExceptions(): void {
  assert.equal(READ_TOOL_NAMES.length, 43);
  assert.equal(WRITE_TOOL_NAMES.length, 33);
  assert.equal(AI_WORKBENCH_CAPABILITY_EXCEPTIONS.length, 23);
  for (const tool of [
    ...CONFIG_TOOL_NAMES,
    ...CLIENT_TOOL_NAMES,
    ...CHAOS_TOOL_NAMES,
    ...BUDGET_READ_TOOL_NAMES,
  ]) {
    assert.ok(
      AI_WORKBENCH_CAPABILITY_EXCEPTIONS.some(
        (entry) =>
          entry.method === 'GET' &&
          entry.tool === tool &&
          entry.path.startsWith('/api/v1/ai-workbench/forensics/'),
      ),
      `${tool} 精确例外三元组`,
    );
  }
}

function assertConfigCapabilityRows(ctx: Awaited<ReturnType<typeof createB3bApp>>): void {
  for (const tool of [
    ...CONFIG_TOOL_NAMES,
    ...CLIENT_TOOL_NAMES,
    ...CHAOS_TOOL_NAMES,
    ...BUDGET_READ_TOOL_NAMES,
  ]) {
    const row = ctx.db
      .prepare(
        'SELECT source, method, risk, elevated, enabled, stale, role_visibility, path FROM ai_workbench_capabilities WHERE tool_name = ?',
      )
      .get(tool) as Record<string, unknown>;
    assert.ok(row, `${tool} 落库`);
    assert.equal(row.source, 'route');
    assert.equal(row.method, 'GET');
    assert.equal(row.risk, 'read');
    assert.equal(row.elevated, 0);
    assert.equal(row.enabled, 1);
    assert.equal(row.stale, 0);
    assert.equal(row.role_visibility, '[]');
    assert.match(String(row.path), /^\/api\/v1\/ai-workbench\/forensics\//);
  }
  const countRead = ctx.db
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_workbench_capabilities WHERE risk = 'read' AND stale = 0",
    )
    .get() as { n: number };
  assert.equal(countRead.n, 43);
}

function rolePolicyOf(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
  name: string,
): { tools: string[]; prompt: string } {
  const row = ctx.db
    .prepare(
      'SELECT tool_policy, system_prompt FROM ai_workbench_agents WHERE name = ? AND builtin = 1',
    )
    .get(name) as { tool_policy: string; system_prompt: string } | undefined;
  assert.ok(row, `内置角色 ${name} 存在`);
  return {
    tools: JSON.parse(row.tool_policy) as string[],
    prompt: row.system_prompt,
  };
}

type RoleSeed = (typeof FORENSICS_BUILTIN_ROLE_SEEDS)[number];

function assertDiagnosisAndReviewRoleTools(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
  role: string,
  seed: RoleSeed,
): void {
  const policy = rolePolicyOf(ctx, role);
  for (const tool of [
    ...FORENSICS_TOOL_NAMES,
    ...CONFIG_TOOL_NAMES,
    ...CLIENT_TOOL_NAMES,
    ...CHAOS_TOOL_NAMES,
    SEARCH_KNOWLEDGE_TOOL,
  ]) {
    assert.ok(policy.tools.includes(tool), `${role} 可达 ${tool}`);
  }
  assert.equal(
    policy.tools.length,
    seed.oldTools.length +
      FORENSICS_TOOL_NAMES.length +
      CONFIG_TOOL_NAMES.length +
      CLIENT_TOOL_NAMES.length +
      CHAOS_TOOL_NAMES.length +
      1,
    `${role} 追加后为旧工具 + 7 取证 + 3 配置只读 + 5 虚拟客户端 + 3 混沌自检 + search_knowledge`,
  );
  assert.ok(policy.prompt.includes('工作补充：'));
  for (const tool of BUDGET_READ_TOOL_NAMES) {
    assert.equal(policy.tools.includes(tool), false, `${role} 默认不含预算只读工具 ${tool}`);
  }
}

function assertPhase4b5RoleTools(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
  seeds: Map<string, RoleSeed>,
): void {
  // Phase 4 批 5/6：配置师 +6（配置时光机 4 件 + search_knowledge + 通知渠道清单）；安全审计员 +4；通用助手 +1。
  const configurator = rolePolicyOf(ctx, '配置师');
  assert.deepEqual(configurator.tools, [
    ...(seeds.get('配置师')?.oldTools ?? []),
    'get_config_changes',
    'get_object_history',
    'diff_config_version',
    'analyze_config_impact',
    SEARCH_KNOWLEDGE_TOOL,
    'list_notification_channels',
  ]);
  assert.equal(configurator.prompt.includes('工作补充：'), false, '配置师零新增提示词同步');
  for (const tool of [...CLIENT_TOOL_NAMES, ...CHAOS_TOOL_NAMES, ...BUDGET_READ_TOOL_NAMES]) {
    assert.equal(configurator.tools.includes(tool), false, `配置师不含 ${tool}`);
  }
  const auditor = rolePolicyOf(ctx, '安全审计员');
  assert.deepEqual(auditor.tools, [
    ...(seeds.get('安全审计员')?.oldTools ?? []),
    'get_config_changes',
    'get_object_history',
    'diff_config_version',
    SEARCH_KNOWLEDGE_TOOL,
  ]);
  assert.equal(auditor.tools.includes('analyze_config_impact'), false, '安全审计员不含影响分析');
  const generic = rolePolicyOf(ctx, '通用助手');
  assert.deepEqual(generic.tools, [
    ...(seeds.get('通用助手')?.oldTools ?? []),
    SEARCH_KNOWLEDGE_TOOL,
  ]);
  assert.equal(generic.prompt.includes('工作补充：'), false, '通用助手零新增提示词同步');
  const budget = rolePolicyOf(ctx, '预算管家');
  assert.deepEqual(budget.tools, [
    'get_ai_usage',
    'get_traffic_stats',
    ...BUDGET_READ_TOOL_NAMES,
    SEARCH_KNOWLEDGE_TOOL,
  ]);
  assert.ok(budget.prompt.includes('工作补充：'));
  for (const tool of [
    ...CONFIG_TOOL_NAMES,
    ...CLIENT_TOOL_NAMES,
    ...CHAOS_TOOL_NAMES,
    ...WRITE_TOOL_NAMES,
  ]) {
    assert.equal(budget.tools.includes(tool), false, `预算管家不含 ${tool}`);
  }
}

function assertBuiltinRoleTools(ctx: Awaited<ReturnType<typeof createB3bApp>>): void {
  const seeds = new Map(FORENSICS_BUILTIN_ROLE_SEEDS.map((seed) => [seed.name, seed]));
  for (const role of ['值班诊断员', '事故复盘员']) {
    const seed = seeds.get(role);
    assert.ok(seed);
    assertDiagnosisAndReviewRoleTools(ctx, role, seed);
  }
  assertPhase4b5RoleTools(ctx, seeds);
}

function setBuiltinPolicy(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
  name: string,
  tools: readonly string[],
): void {
  ctx.db
    .prepare('UPDATE ai_workbench_agents SET tool_policy = ? WHERE name = ? AND builtin = 1')
    .run(JSON.stringify(tools), name);
}

function assertBudgetRoleSync(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
  seeds: Map<string, RoleSeed>,
): void {
  // Phase 4 批 4：预算管家只匹配迁移原值，幂等且不覆盖自定义。
  const budgetSeed = seeds.get('预算管家');
  assert.ok(budgetSeed);
  const budgetFinal = [...budgetSeed.oldTools, ...BUDGET_READ_TOOL_NAMES, SEARCH_KNOWLEDGE_TOOL];
  assert.deepEqual(rolePolicyOf(ctx, '预算管家').tools, budgetFinal);
  setBuiltinPolicy(ctx, '预算管家', budgetSeed.oldTools);
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 6).updated, 1);
  assert.deepEqual(rolePolicyOf(ctx, '预算管家').tools, budgetFinal);
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 7).updated, 0);
  // 批 4 目标值（2 + 3 预算只读 = 5 项）识别为中间已知旧值并升到终值 6 项。
  const batch4Budget = [...budgetSeed.oldTools, ...BUDGET_READ_TOOL_NAMES];
  setBuiltinPolicy(ctx, '预算管家', batch4Budget);
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 7).updated, 1);
  assert.deepEqual(rolePolicyOf(ctx, '预算管家').tools, budgetFinal);
  const customBudget = [...budgetSeed.oldTools, 'list_resources'];
  setBuiltinPolicy(ctx, '预算管家', customBudget);
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 8).updated, 0);
  assert.deepEqual(rolePolicyOf(ctx, '预算管家').tools, customBudget);
  ctx.db
    .prepare(
      "UPDATE ai_workbench_agents SET system_prompt = '自定义预算提示词' WHERE name = '预算管家' AND builtin = 1",
    )
    .run();
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 9).updated, 0);
  assert.equal(rolePolicyOf(ctx, '预算管家').prompt, '自定义预算提示词');
}

function assertRoleSyncKnownOldAndCustom(ctx: Awaited<ReturnType<typeof createB3bApp>>): void {
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 1).updated, 0);
  const seeds = new Map(FORENSICS_BUILTIN_ROLE_SEEDS.map((seed) => [seed.name, seed]));
  const seed = FORENSICS_BUILTIN_ROLE_SEEDS[0];
  if (!seed) throw new Error('缺少内置角色种子');
  const phase3 = [...seed.oldTools, ...FORENSICS_TOOL_NAMES];
  const finalTools = [
    ...phase3,
    ...CONFIG_TOOL_NAMES,
    ...CLIENT_TOOL_NAMES,
    ...CHAOS_TOOL_NAMES,
    SEARCH_KNOWLEDGE_TOOL,
  ];
  setBuiltinPolicy(ctx, seed.name, phase3);
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 2).updated, 1);
  assert.deepEqual(rolePolicyOf(ctx, seed.name).tools, finalTools);
  // Phase 4 批 2：批 1 目标值（旧值 + 7 取证 + 3 配置只读）识别为已知旧值并追加 5 件。
  const batch1Tools = [...phase3, ...CONFIG_TOOL_NAMES];
  setBuiltinPolicy(ctx, seed.name, batch1Tools);
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 3).updated, 1);
  assert.deepEqual(rolePolicyOf(ctx, seed.name).tools, finalTools);
  // Phase 4 批 3：批 2 终值（旧值 + 7 取证 + 3 配置只读 + 5 虚拟客户端）识别为已知旧值并追加 3 件。
  const batch2Tools = [...phase3, ...CONFIG_TOOL_NAMES, ...CLIENT_TOOL_NAMES];
  setBuiltinPolicy(ctx, seed.name, batch2Tools);
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 4).updated, 1);
  assert.deepEqual(rolePolicyOf(ctx, seed.name).tools, finalTools);
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 5).updated, 0);
  ctx.db
    .prepare(
      "UPDATE ai_workbench_agents SET tool_policy = '[\"list_resources\"]', system_prompt = '自定义提示词' WHERE name = ? AND builtin = 1",
    )
    .run('事故复盘员');
  assert.equal(syncForensicsBuiltinRoles(ctx.db, () => 3).updated, 0);
  const custom = rolePolicyOf(ctx, '事故复盘员');
  assert.deepEqual(custom.tools, ['list_resources']);
  assert.equal(custom.prompt, '自定义提示词');
  assertBudgetRoleSync(ctx, seeds);
}

test('AC-03/AC-18：能力表只读工具与例外 23 条；内置角色追加配置只读、5 个虚拟客户端、3 个混沌自检与预算只读工具且不改自定义', async (t) => {
  assertToolCountsAndExceptions();
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(ctx.app.routeManifest),
    db: ctx.db,
  });
  assertConfigCapabilityRows(ctx);
  assertBuiltinRoleTools(ctx);
  assertRoleSyncKnownOldAndCustom(ctx);
});

async function assertDispatcherRejectsRollback(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
  runId: number,
): Promise<void> {
  let writePortCalled = false;
  const dispatcher = createToolDispatcher({
    db: ctx.db,
    writeTools: {
      createProposal: async () => {
        writePortCalled = true;
        return {};
      },
    },
  });
  for (const tool of ['restore_resource_version', 'restore_aggregate_version']) {
    await assert.rejects(
      () =>
        dispatcher({
          toolName: tool,
          args:
            tool === 'restore_resource_version'
              ? { resourceId: 1, versionNo: 1 }
              : { aggregateId: 1, versionNo: 1 },
          allowedTools: [tool],
          signal: new AbortController().signal,
          context: { runId, actor: 'system' },
        }) as Promise<unknown>,
      (error: unknown) =>
        error instanceof ToolDispatchError &&
        error.code === 'not_in_policy' &&
        String(error.message).includes('无人值守'),
      `${tool} 分发层拒绝`,
    );
  }
  assert.equal(writePortCalled, false, '分发层拒绝在写端口前');
}

async function assertTriggerProposalRejectsRollback(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
  runId: number,
): Promise<void> {
  const services = ctx.app.services as unknown as { aiWorkbench: AiWorkbenchPort };
  const cap = ctx.db
    .prepare(
      "SELECT method, path, operation_id, schema_hash, elevated FROM ai_workbench_capabilities WHERE tool_name = 'restore_resource_version'",
    )
    .get() as {
    method: string;
    path: string;
    operation_id: string;
    schema_hash: string;
    elevated: number;
  };
  await assert.rejects(
    () =>
      services.aiWorkbench.createWriteProposal({
        toolName: 'restore_resource_version',
        capability: {
          risk: 'write',
          elevated: cap.elevated,
          schema_hash: cap.schema_hash,
          method: cap.method,
          path: cap.path,
          operation_id: cap.operation_id,
        },
        args: { resourceId: 1, versionNo: 1 },
        runContext: { runId, actor: 'system' },
      }),
    /触发器来源|非路由|无人值守/,
  );
  assert.equal(
    Number(
      (ctx.db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_proposals').get() as { n: number }).n,
    ),
    0,
    '提案零行',
  );
}

test('AC-17：回滚工具触发器运行双层拒绝（分发器 + 提案创建），无提案落库', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(ctx.app.routeManifest),
    db: ctx.db,
  });
  ctx.db
    .prepare(
      "UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = '[\"通用助手\"]' WHERE tool_name IN ('restore_resource_version','restore_aggregate_version')",
    )
    .run();
  const run = ctx.db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, source, input, status, started_by, created_at) VALUES (NULL, 'trigger', '无人值守', 'running', 'system', 1000)",
    )
    .run();
  const runId = Number(run.lastInsertRowid);
  await assertDispatcherRejectsRollback(ctx, runId);
  await assertTriggerProposalRejectsRollback(ctx, runId);
});

async function createResourceWithVersions(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
  name: string,
  contents: string[],
): Promise<number> {
  const created = await ctx.request('POST', '/api/v1/resources', {
    body: { name, kind: 'rules', content: contents[0] },
  });
  assert.equal(created.statusCode, 201, created.payload);
  const id = Number(json(created).data.resource.id);
  for (const content of contents.slice(1)) {
    const current = await ctx.request('GET', `/api/v1/resources/${id}`);
    const saved = await ctx.request('PUT', `/api/v1/resources/${id}`, {
      body: { name: (json(current).data as { name: string }).name, content },
      ifMatch: String(current.headers.etag),
    });
    assert.equal(saved.statusCode, 200, saved.payload);
  }
  return id;
}

interface ProfileRenderFixture {
  ruleId: number;
  profileId: number;
  providerUrl: string;
}

interface TvboxRenderFixture {
  tvboxResourceId: number;
  tvboxUrl: string;
}

interface RestoreCapability {
  method: string;
  path: string;
  operation_id: string;
  schema_hash: string;
  elevated: number;
}

async function seedProfileRenderFixture(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
): Promise<ProfileRenderFixture> {
  const ruleId = await createResourceWithVersions(ctx, `${PREFIX}渲染规则`, [
    'DOMAIN,v1-render.example.test,PROXY\n',
    'DOMAIN,v2-render.example.test,PROXY\n',
    'DOMAIN,v3-render.example.test,PROXY\n',
  ]);
  const profileToken = `${PREFIX}profile-token`;
  const profileCreated = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: `${PREFIX}渲染整包`,
      slug: `${PREFIX}render-profile`,
      kind: 'profile',
      accessToken: profileToken,
      config: {
        subscriptions: [],
        rules: [{ type: 'resource', id: ruleId, interval: 86400 }],
        groups: [{ name: 'PROXY', type: 'select', members: [{ type: 'builtin', name: 'DIRECT' }] }],
        settings: {},
        final: 'PROXY',
      },
    },
  });
  assert.equal(profileCreated.statusCode, 201, profileCreated.payload);
  const profileId = Number(json(profileCreated).data.aggregate.id);
  ctx.db
    .prepare(
      'INSERT INTO subscription_content_cache (aggregate_id, format_id, signature, content, cached_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(profileId, 'mihomo', 'stale-sig', 'stale-content-v3', '2026-12-29T00:00:00.000Z');
  const ruleKey = aggregateProviderKey(profileId, 'resource', ruleId);
  const providerUrl = `/profile/${PREFIX}render-profile/rule/${ruleKey}?token=${encodeURIComponent(profileToken)}`;
  const beforeProvider = await ctx.request('GET', providerUrl);
  assert.equal(beforeProvider.statusCode, 200, beforeProvider.payload);
  assert.ok(beforeProvider.payload.includes('v3-render.example.test'));
  return { ruleId, profileId, providerUrl };
}

async function seedTvboxRenderFixture(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
): Promise<TvboxRenderFixture> {
  const tvboxResourceCreated = await ctx.request('POST', '/api/v1/resources', {
    body: {
      name: `${PREFIX}TVBox源`,
      kind: 'tvbox_json',
      content: JSON.stringify({
        sites: [{ key: 's1', name: '站点', type: 0, api: 'https://tvbox-v2.example.test/api' }],
      }),
    },
  });
  assert.equal(tvboxResourceCreated.statusCode, 201, tvboxResourceCreated.payload);
  const tvboxResourceId = Number(json(tvboxResourceCreated).data.resource.id);
  const first = await ctx.request('GET', `/api/v1/resources/${tvboxResourceId}`);
  const updated = await ctx.request('PUT', `/api/v1/resources/${tvboxResourceId}`, {
    body: {
      name: (json(first).data as { name: string }).name,
      content: JSON.stringify({
        sites: [{ key: 's1', name: '站点', type: 0, api: 'https://tvbox-v3.example.test/api' }],
      }),
    },
    ifMatch: String(first.headers.etag),
  });
  assert.equal(updated.statusCode, 200, updated.payload);
  const tvboxToken = `${PREFIX}tvbox-token`;
  const tvboxAggCreated = await ctx.request('POST', '/api/v1/aggregates', {
    body: {
      name: `${PREFIX}渲染TVBox`,
      slug: `${PREFIX}render-tvbox`,
      kind: 'tvbox',
      accessToken: tvboxToken,
      config: { sources: [], customResourceIds: [tvboxResourceId] },
    },
  });
  assert.equal(tvboxAggCreated.statusCode, 201, tvboxAggCreated.payload);
  const tvboxUrl = `/tvbox/${PREFIX}render-tvbox?format=single&token=${encodeURIComponent(tvboxToken)}`;
  const beforeTvbox = await ctx.request('GET', tvboxUrl);
  assert.equal(beforeTvbox.statusCode, 200, beforeTvbox.payload);
  assert.ok(beforeTvbox.payload.includes('tvbox-v3.example.test'));
  return { tvboxResourceId, tvboxUrl };
}

function loadRestoreCapability(ctx: Awaited<ReturnType<typeof createB3bApp>>): RestoreCapability {
  return ctx.db
    .prepare(
      "SELECT method, path, operation_id, schema_hash, elevated FROM ai_workbench_capabilities WHERE tool_name = 'restore_resource_version'",
    )
    .get() as unknown as RestoreCapability;
}

async function createAndApproveRestore(
  services: AiWorkbenchPort,
  cap: RestoreCapability,
  args: { resourceId: number; versionNo: number },
): Promise<{ id: number; number: string }> {
  const created = (await services.createWriteProposal({
    toolName: 'restore_resource_version',
    capability: {
      risk: 'write',
      elevated: cap.elevated,
      schema_hash: cap.schema_hash,
      method: cap.method,
      path: cap.path,
      operation_id: cap.operation_id,
    },
    args,
    runContext: { runId: 0, actor: 'admin' },
  })) as { proposal: { id: number; number: string } };
  await services.approveProposal(
    created.proposal.id,
    { proposalRevision: 1, confirm: true },
    ACTOR,
  );
  return created.proposal;
}

async function assertProfileRenderAfterRollback(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
  services: AiWorkbenchPort,
  cap: RestoreCapability,
  fixture: ProfileRenderFixture,
): Promise<void> {
  const proposal = await createAndApproveRestore(services, cap, {
    resourceId: fixture.ruleId,
    versionNo: 1,
  });
  const row = ctx.db
    .prepare('SELECT status, exec_result FROM ai_workbench_proposals WHERE id = ?')
    .get(proposal.id) as { status: string; exec_result: string };
  assert.equal(row.status, 'completed');
  assert.ok(JSON.parse(row.exec_result).message.includes('回滚到版本 1'));
  const afterProvider = await ctx.request('GET', fixture.providerUrl);
  assert.equal(afterProvider.statusCode, 200, afterProvider.payload);
  assert.ok(afterProvider.payload.includes('v1-render.example.test'));
  assert.equal(afterProvider.payload.includes('v3-render.example.test'), false);
  assert.equal(
    Number(
      (
        ctx.db
          .prepare('SELECT COUNT(*) AS n FROM subscription_content_cache WHERE aggregate_id = ?')
          .get(fixture.profileId) as { n: number }
      ).n,
    ),
    0,
    '引用方订阅输出缓存已清',
  );
  const restoreAudit = auditRows(ctx.db, 'resource.restore').at(-1);
  assert.ok(restoreAudit);
  const detail = JSON.parse(String(restoreAudit.detail)) as Record<string, unknown>;
  assert.equal(detail.contentCacheCleared, 1);
  assert.equal(detail.affectedAggregates, 1);
}

async function assertTvboxRenderAfterRollback(
  ctx: Awaited<ReturnType<typeof createB3bApp>>,
  services: AiWorkbenchPort,
  cap: RestoreCapability,
  fixture: TvboxRenderFixture,
): Promise<void> {
  await createAndApproveRestore(services, cap, {
    resourceId: fixture.tvboxResourceId,
    versionNo: 1,
  });
  const afterTvbox = await ctx.request('GET', fixture.tvboxUrl);
  assert.equal(afterTvbox.statusCode, 200, afterTvbox.payload);
  assert.ok(afterTvbox.payload.includes('tvbox-v2.example.test'));
  assert.equal(afterTvbox.payload.includes('tvbox-v3.example.test'), false);
}

test('AC-16：资源回滚后引用方输出与缓存一致（profile rule-provider 与 TVBox 输出）', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(ctx.app.routeManifest),
    db: ctx.db,
  });
  ctx.db
    .prepare(
      "UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = '[\"通用助手\"]' WHERE tool_name = 'restore_resource_version'",
    )
    .run();
  const profile = await seedProfileRenderFixture(ctx);
  const tvbox = await seedTvboxRenderFixture(ctx);
  const services = (ctx.app.services as unknown as { aiWorkbench: AiWorkbenchPort }).aiWorkbench;
  const cap = loadRestoreCapability(ctx);
  await assertProfileRenderAfterRollback(ctx, services, cap, profile);
  await assertTvboxRenderAfterRollback(ctx, services, cap, tvbox);
});

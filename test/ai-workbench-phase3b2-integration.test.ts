/*
 * Phase 3 批次 2 集成用例：
 * - AC-09 7 个新只读能力首落库启用/route/GET/read、内置两角色开箱可达、其余角色不可达、
 *   同步幂等、管理员自定义不被覆盖；
 * - AC-11 引用类型新增 host / mcp_server（数字编号、存在性、拒绝口径同既有）；
 * - AC-12 触发器来源仅放开 create_output(postmortem)（两层同一判定）、其余拒绝、提案待审批+二次确认；
 * - AC-13 五个新审计动作 detail 标量白名单；
 * - AC-07 / AC-09 HTTP：读数与 7 取证路由 Cookie-only（匿名 401 / 两种 PAT 403 / 管理员 200 / no-store）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { PlatformDatabase } from '../src/types/db.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { syncForensicsBuiltinRoles } from '../src/modules/ai-workbench/forensics/role-sync.js';
import { FORENSICS_TOOL_NAMES } from '../src/modules/ai-workbench/forensics/tool-names.js';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import { validateReferences } from '../src/modules/ai-workbench/runtime/run-launch.js';
import {
  isTriggerRunOutputAllowed,
  OUTPUT_WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/output-write-schemas.js';
import {
  createProposalDraft,
  ProposalValidationError,
} from '../src/modules/ai-workbench/proposals/proposal-create.js';
import { createProposalDomains } from '../src/modules/ai-workbench/proposals/domains.js';
import { getProposal } from '../src/modules/ai-workbench/proposals/state.js';
import {
  OUTPUT_AUDIT_ACTIONS,
  outputBootstrapAuditDetail,
  outputDeliverFailedAuditDetail,
  outputDeliveredAuditDetail,
  outputGeneratedAuditDetail,
  outputGenerateFailedAuditDetail,
} from '../src/modules/ai-workbench/outputs/audit.js';
import { createPatContext } from './helpers/pat-app.ts';

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aip3b2-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function seedCapabilitiesAndRoles(pat: Awaited<ReturnType<typeof createPatContext>>): void {
  syncCapabilitiesFromManifest({
    entries: capabilityManifestEntries(pat.app.routeManifest),
    db: pat.db,
  });
  syncForensicsBuiltinRoles(pat.db, () => 500);
}

function assertForensicsCapabilityRows(db: PlatformDatabase): void {
  const rows = db
    .prepare(
      'SELECT tool_name, source, method, risk, elevated, enabled, stale, role_visibility, path FROM ai_workbench_capabilities WHERE tool_name IN (' +
        FORENSICS_TOOL_NAMES.map(() => '?').join(',') +
        ') ORDER BY tool_name',
    )
    .all(...FORENSICS_TOOL_NAMES) as Array<Record<string, unknown>>;
  assert.equal(rows.length, 7);
  for (const row of rows) {
    assert.equal(row.source, 'route');
    assert.equal(row.method, 'GET');
    assert.equal(row.risk, 'read');
    assert.equal(row.elevated, 0);
    assert.equal(row.enabled, 1, `${row.tool_name} 默认启用`);
    assert.equal(row.stale, 0);
    assert.equal(row.role_visibility, '[]');
    assert.match(String(row.path), /^\/api\/v1\/ai-workbench\/forensics\//);
  }
}

function assertRolePolicies(db: PlatformDatabase): void {
  const roles = db
    .prepare('SELECT name, tool_policy FROM ai_workbench_agents WHERE builtin = 1')
    .all() as Array<{ name: string; tool_policy: string }>;
  const policyOf = (name: string) =>
    JSON.parse(roles.find((r) => r.name === name)?.tool_policy ?? '[]') as string[];
  for (const name of ['值班诊断员', '事故复盘员']) {
    for (const tool of FORENSICS_TOOL_NAMES) {
      assert.ok(policyOf(name).includes(tool), `${name} 开箱可达 ${tool}`);
    }
  }
  // Phase 4 批 5：配置师 / 安全审计员获 get_object_history（配置时光机）；预算管家 / 通用助手仍不可达取证工具。
  for (const name of ['配置师', '安全审计员']) {
    for (const tool of FORENSICS_TOOL_NAMES) {
      const expected = tool === 'get_object_history';
      assert.equal(policyOf(name).includes(tool), expected, `${name} 取证工具 ${tool}`);
    }
  }
  for (const name of ['预算管家', '通用助手']) {
    for (const tool of FORENSICS_TOOL_NAMES) {
      assert.equal(policyOf(name).includes(tool), false, `${name} 默认不可达 ${tool}`);
    }
  }
}

function assertCustomRoleUntouched(db: PlatformDatabase): void {
  db.prepare(
    "UPDATE ai_workbench_agents SET system_prompt = '自定义提示词', tool_policy = '[\"list_resources\"]' WHERE name = '事故复盘员'",
  ).run();
  const read = () =>
    db
      .prepare(
        "SELECT tool_policy, system_prompt, updated_at FROM ai_workbench_agents WHERE name = '事故复盘员'",
      )
      .get() as { tool_policy: string; system_prompt: string; updated_at: unknown };
  const before = read();
  assert.equal(syncForensicsBuiltinRoles(db, () => 999_999).updated, 0, '自定义角色不更新');
  assert.deepEqual(read(), before, '自定义角色零变化');
  assert.equal(syncForensicsBuiltinRoles(db, () => 999_999).updated, 0, '幂等');
}

test('AC-09 能力登记与内置角色：7 工具默认启用、两角色开箱可达、其余不可达、同步幂等且不覆盖自定义', async (t) => {
  const pat = await createPatContext(t);
  seedCapabilitiesAndRoles(pat);
  assertForensicsCapabilityRows(pat.db);
  assertRolePolicies(pat.db);
  assertCustomRoleUntouched(pat.db);
});

function seedReferenceObjects(db: PlatformDatabase): void {
  db.prepare(
    `INSERT INTO resources (id, slug, name, kind, created_at, updated_at)
     VALUES (1, 'r1', '资源甲', 'rules', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO aggregates (id, slug, name, collection, created_at, updated_at)
     VALUES (1, 'a1', '聚合甲', 'subscription', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO service_monitors (id, name, name_key, type, target_cipher, target_summary_cipher, created_at, updated_at)
     VALUES (1, '监控甲', 'm1', 'http', 'c', 's', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO monitor_maintenance_windows (id, title, starts_at, ends_at, created_at, updated_at)
     VALUES (1, '维护甲', '2026-01-01', '2026-01-02', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO status_page_events (id, title, status, created_at, updated_at)
     VALUES (1, '事件甲', 'resolved', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO ai_workbench_triggers (id, name, type, schedule, prompt_template)
     VALUES (1, '触发器甲', 'cron', '0 * * * *', '提示词')`,
  ).run();
  db.prepare(
    `INSERT INTO hosts (id, name, name_key, token_cipher, token_hash, created_at, updated_at)
     VALUES (1, '主机甲', 'h1', 'c', 'h', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO mcp_servers (id, name, slug, transport, config_cipher, created_at, updated_at)
     VALUES (1, 'MCP甲', 'mcp-a', 'http', 'c', '2026-01-01', '2026-01-01')`,
  ).run();
  db.prepare(
    `INSERT INTO ai_workbench_outputs (id, type, title, definition, schedule, delivery, enabled, created_at, updated_at)
     VALUES (1, 'widget', '产出甲', '{}', NULL, '{}', 1, 10, 10)`,
  ).run();
}

const REFERENCE_DEPS = {
  findAggregateById: (id: number) => (id === 1 ? { id: 1 } : null),
  findSubscriptionById: (id: unknown) => (id === 'sub-1' ? { name: 'sub-1' } : null),
};

const VALID_REFERENCES = [
  { type: 'resource', id: '1' },
  { type: 'aggregate', id: '1' },
  { type: 'subscription', id: 'sub-1' },
  { type: 'monitor', id: '1' },
  { type: 'maintenance_window', id: '1' },
  { type: 'status_event', id: '1' },
  { type: 'trigger', id: '1' },
  { type: 'host', id: '1' },
  { type: 'mcp_server', id: '1' },
  // Phase 3 批 3：产出引用（10 类；仅数字编号）。
  { type: 'output', id: '1' },
];

const INVALID_REFERENCES = [
  { type: 'host', id: '2' },
  { type: 'mcp_server', id: '2' },
  { type: 'host', id: 'abc' },
  { type: 'mcp_server', id: '0' },
  { type: 'mcp_server', id: '01' },
  { type: 'unknown', id: '1' },
  { type: 'resource', id: 'no/slash' },
  // Phase 3 批 3：产出引用负向（不存在 / 非数字 / 前导零 / 0 / 科学计数 / 超长 / 已删）。
  { type: 'output', id: '2' },
  { type: 'output', id: 'abc' },
  { type: 'output', id: '0' },
  { type: 'output', id: '01' },
  { type: 'output', id: '1e3' },
  { type: 'output', id: '1234567890123' },
];

test('AC-11 引用类型 10 类：主机 / MCP 服务器 / 产出仅数字编号且校验存在性，其它非法口径不变', (t) => {
  const db = makeDb(t);
  seedReferenceObjects(db);
  assert.equal(validateReferences(db, VALID_REFERENCES, REFERENCE_DEPS), null, '10 类合法引用通过');
  // 已删产出：行不存在即 invalid_reference（同一校验路径）。
  db.prepare('DELETE FROM ai_workbench_outputs WHERE id = 1').run();
  assert.equal(
    validateReferences(db, [{ type: 'output', id: '1' }], REFERENCE_DEPS),
    'invalid_reference',
    '已删产出引用拒绝',
  );
  db.prepare(
    `INSERT INTO ai_workbench_outputs (id, type, title, definition, schedule, delivery, enabled, created_at, updated_at)
     VALUES (1, 'widget', '产出甲', '{}', NULL, '{}', 1, 10, 10)`,
  ).run();
  for (const bad of INVALID_REFERENCES) {
    assert.equal(
      validateReferences(db, [bad], REFERENCE_DEPS),
      'invalid_reference',
      `非法引用拒绝：${JSON.stringify(bad)}`,
    );
  }
  // 既有 9 类零回归：逐类单独合法 + 既有非法用例都已拒绝。
  for (const ref of VALID_REFERENCES.filter((item) => item.type !== 'output')) {
    assert.equal(validateReferences(db, [ref], REFERENCE_DEPS), null, `既有引用通过：${ref.type}`);
  }
});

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

function assertTriggerAllowFn(): void {
  assert.equal(
    isTriggerRunOutputAllowed({
      toolName: 'create_output',
      path: 'tool:output/create',
      risk: 'write',
      args: { body: { type: 'postmortem' } },
    }),
    true,
  );
  const denied: Array<[string, string, string, Record<string, unknown>]> = [
    ['create_output', 'tool:output/create', 'write', { body: { type: 'report' } }],
    ['create_output', 'tool:output/create', 'write', { body: { type: 'widget' } }],
    ['create_output', 'tool:output/create', 'write', { body: {} }],
    ['create_output', 'tool:output/create', 'write', { body: 'postmortem' }],
    ['create_output', 'tool:output/create', 'write', { body: { type: 'Postmortem' } }],
    ['create_output', 'tool:output/create', 'write', { body: { type: ' postmortem' } }],
    ['create_output', 'tool:output/create', 'write', { body: { type: 'postmortem ' } }],
    ['create_output', 'tool:output/create', 'write', { body: { type: 1 } }],
    ['create_output', 'tool:output/create', 'write', { body: { type: ['postmortem'] } }],
    ['create_output', 'tool:output/create', 'write', { body: ['postmortem'] }],
    ['create_output', 'tool:output/create', 'write', { body: null }],
    ['create_output', 'tool:output/create', 'write', { body: undefined }],
    ['create_output', 'tool:output/create', 'write', {}],
    ['update_output', 'tool:output/update', 'write', { body: { type: 'postmortem' } }],
    ['toggle_output', 'tool:output/toggle', 'write', { enabled: true }],
    ['delete_output', 'tool:output/delete', 'delete', { id: 1 }],
  ];
  for (const [toolName, path, risk, args] of denied) {
    assert.equal(
      isTriggerRunOutputAllowed({ toolName, path, risk, args }),
      false,
      `${toolName} ${JSON.stringify(args)} 不放行`,
    );
  }
}

interface TriggerWorld {
  db: PlatformDatabase;
  runId: number;
  executor: {
    db: PlatformDatabase;
    audit: { write: () => undefined };
    warn: () => undefined;
    now: () => number;
    domains: ReturnType<typeof createProposalDomains>;
    reloadCapability: () => undefined;
  };
}

function setupTriggerWorld(t: { after(fn: () => unknown): unknown }): TriggerWorld {
  const db = makeDb(t);
  const ts = '2026-01-01T00:00:00.000Z';
  db.prepare(
    `INSERT INTO notification_channels (id, name, type, enabled, config_encrypted, created_at, updated_at)
     VALUES (1, '渠道一', 'webhook', 1, '', ?, ?)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO status_page_events (id, title, status, created_at, updated_at)
     VALUES (5, '事件五', 'resolved', ?, ?)`,
  ).run(ts, ts);
  const runId = Number(
    (
      db
        .prepare(
          "INSERT INTO ai_workbench_runs (conversation_id, source, input, title, created_at) VALUES (NULL, 'trigger', '无人值守', '触发器运行', 0)",
        )
        .run() as { lastInsertRowid: number | bigint }
    ).lastInsertRowid,
  );
  const executor = {
    db,
    audit: { write: () => undefined },
    warn: () => undefined,
    now: () => 1000,
    domains: createProposalDomains(makeDomainDeps(db) as never),
    reloadCapability: () => undefined,
  };
  return { db, runId, executor };
}

function assertTriggerCreateAllowed(world: TriggerWorld): void {
  const { db, runId, executor } = world;
  const beforeRows = (
    db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_outputs').get() as { n: number }
  ).n;
  const identity = OUTPUT_WRITE_TOOL_OPERATIONS.create_output;
  const created = createProposalDraft(executor as never, {
    toolName: 'create_output',
    capability: {
      risk: 'write',
      elevated: 0,
      schema_hash: 'a'.repeat(64),
      method: identity.method,
      path: identity.path,
      operation_id: identity.operationId,
    },
    args: {
      body: {
        title: '触发器复盘草稿',
        type: 'postmortem',
        definition: { markdown: '# 复盘', sourceEventId: 5 },
      },
    },
    runContext: { runId, actor: 'admin' },
  }) as { proposal: { id: number; status: string; elevated: boolean; requiresConfirm: boolean } };
  assert.equal(created.proposal.status, 'awaiting_approval');
  assert.equal(created.proposal.elevated, true, '触发器来源强制标高危');
  assert.equal(created.proposal.requiresConfirm, true);
  const row = getProposal(db, created.proposal.id);
  assert.equal(row?.run_id, runId, '带溯源运行');
  assert.equal(row?.elevated, 1);
  assert.equal(
    (db.prepare('SELECT COUNT(*) AS n FROM ai_workbench_outputs').get() as { n: number }).n,
    beforeRows,
    '未批准前产出表零变化',
  );
}

function assertTriggerCreateDenied(world: TriggerWorld): void {
  const { runId, executor } = world;
  const cases: Array<[string, Record<string, unknown>]> = [
    [
      'create_output',
      {
        body: {
          title: '报表',
          type: 'report',
          definition: { reportKind: 'traffic', period: 'day' },
          schedule: '0 9 * * *',
          delivery: { channelIds: [1] },
        },
      },
    ],
    [
      'create_output',
      {
        body: {
          title: '看板',
          type: 'widget',
          definition: { metrics: ['traffic.requests'], display: { chart: 'line' } },
        },
      },
    ],
    ['update_output', { id: 1, body: { title: '改' } }],
    ['toggle_output', { id: 1, enabled: true }],
    ['delete_output', { id: 1 }],
  ];
  for (const [toolName, args] of cases) {
    const op = OUTPUT_WRITE_TOOL_OPERATIONS[toolName as keyof typeof OUTPUT_WRITE_TOOL_OPERATIONS];
    assert.throws(
      () =>
        createProposalDraft(executor as never, {
          toolName,
          capability: {
            risk: op.risk,
            elevated: 0,
            schema_hash: 'a'.repeat(64),
            method: op.method,
            path: op.path,
            operation_id: op.operationId,
          },
          args,
          runContext: { runId, actor: 'admin' },
        }),
      (error: unknown) => error instanceof ProposalValidationError,
      `${toolName} 应被拒绝`,
    );
  }
}

test('AC-12 触发器来源仅放开 create_output(postmortem)：提案待审批+二次确认+溯源、其余拒绝', (t) => {
  assertTriggerAllowFn();
  const world = setupTriggerWorld(t);
  assertTriggerCreateAllowed(world);
  assertTriggerCreateDenied(world);
});

test('AC-13 生成类审计动作 detail 只含标量白名单（无正文/配置/凭据）', () => {
  const generated = outputGeneratedAuditDetail({
    outputId: 1,
    title: '标题',
    type: 'report',
    source: 'schedule',
    bytes: 123,
    windowStart: 10,
    windowEnd: 20,
  });
  assert.deepEqual(Object.keys(generated).sort(), [
    'bytes',
    'outputId',
    'source',
    'title',
    'type',
    'windowEnd',
    'windowStart',
  ]);
  assert.deepEqual(
    Object.keys(
      outputGenerateFailedAuditDetail({
        outputId: 1,
        title: 't',
        type: 'report',
        failureKind: 'content_too_large',
      }),
    ).sort(),
    ['failureKind', 'outputId', 'title', 'type'],
  );
});

test('AC-13 投递与处置类审计动作 detail 只含标量白名单（无渠道名/配置）', () => {
  assert.deepEqual(
    Object.keys(
      outputDeliveredAuditDetail({
        outputId: 1,
        title: 't',
        type: 'report',
        channelId: 2,
        attempts: 1,
      }),
    ).sort(),
    ['attempts', 'channelId', 'outputId', 'title', 'type'],
  );
  assert.deepEqual(
    Object.keys(
      outputDeliverFailedAuditDetail({
        outputId: 1,
        title: 't',
        type: 'report',
        channelId: 2,
        attempts: 3,
        errorKind: 'timeout',
      }),
    ).sort(),
    ['attempts', 'channelId', 'errorKind', 'outputId', 'title', 'type'],
  );
  assert.deepEqual(
    Object.keys(
      outputBootstrapAuditDetail({ disabledCount: 3, reason: 'legacy_outputs_disabled_once' }),
    ).sort(),
    ['disabledCount', 'reason'],
  );
});

test('AC-13 五个新动作名在单一常量来源中', () => {
  const actions = new Set(Object.values(OUTPUT_AUDIT_ACTIONS));
  for (const action of [
    'ai.output.generated',
    'ai.output.generate_failed',
    'ai.output.delivered',
    'ai.output.deliver_failed',
    'ai.output.bootstrap_disabled',
  ]) {
    assert.ok(actions.has(action as never), `${action} 在单一常量来源中`);
  }
});

const HTTP_ROUTES = [
  '/api/v1/ai-workbench/outputs/999999/readings',
  '/api/v1/ai-workbench/forensics/diagnose?range=24h',
  '/api/v1/ai-workbench/forensics/access-errors?range=24h',
  '/api/v1/ai-workbench/forensics/subscription-checks?range=24h',
  '/api/v1/ai-workbench/forensics/ai-failures?range=24h',
  '/api/v1/ai-workbench/forensics/mcp-checks',
  '/api/v1/ai-workbench/forensics/object-history?objectType=resource&objectId=1',
  '/api/v1/ai-workbench/forensics/status-event?eventId=1',
];

const FORENSICS_BAD_QUERIES = [
  '/api/v1/ai-workbench/forensics/diagnose?range=24h&sql=select',
  '/api/v1/ai-workbench/forensics/diagnose?from=1&to=2',
  '/api/v1/ai-workbench/forensics/diagnose?range=24h&objectType=bogus',
  '/api/v1/ai-workbench/forensics/access-errors?range=bad',
  '/api/v1/ai-workbench/forensics/status-event?eventId=0',
];

function assertNoStore(response: { headers: Record<string, unknown> }, label: string): void {
  assert.match(String(response.headers['cache-control'] ?? ''), /no-store/, `${label} no-store`);
}

async function assertHttpAuthCookieOnly(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  tokens: Array<{ token: string }>,
): Promise<void> {
  for (const url of HTTP_ROUTES) {
    const anon = await pat.app.inject({ method: 'GET', url });
    assert.equal(anon.statusCode, 401, `${url} 匿名 401`);
    assertNoStore(anon, `${url} 401`);
    for (const token of tokens) {
      const denied = await pat.app.inject({
        method: 'GET',
        url,
        headers: { authorization: `Bearer ${token.token}` },
      });
      assert.equal(denied.statusCode, 403, `${url} PAT 403`);
      assertNoStore(denied, `${url} 403`);
      assert.equal((denied.json() as { error?: { code?: string } }).error?.code, 'forbidden');
    }
  }
  for (const url of HTTP_ROUTES.slice(1)) {
    const ok = await pat.app.inject({ method: 'GET', url, headers: { cookie: pat.cookie } });
    assert.equal(ok.statusCode, 200, `${url} 管理员 200`);
    assert.match(String(ok.headers['cache-control'] ?? ''), /no-store/);
  }
}

function seedHttpOutputs(db: PlatformDatabase): { widgetId: number; reportId: number } {
  const now = Date.now();
  const insert = db.prepare(
    `INSERT INTO ai_workbench_outputs (type, title, definition, schedule, delivery, enabled, created_by, created_at, updated_at)
     VALUES (?, ?, ?, NULL, '{}', 0, 'proposal', ?, ?)`,
  );
  const add = (type: string, title: string, definition: unknown) =>
    Number(
      (
        insert.run(type, title, JSON.stringify(definition), now, now) as {
          lastInsertRowid: number | bigint;
        }
      ).lastInsertRowid,
    );
  return {
    widgetId: add('widget', 'HTTP 看板', {
      metrics: ['traffic.requests', 'ai.cost'],
      range: '1h',
      display: { chart: 'line' },
    }),
    reportId: add('report', 'HTTP 报表', { reportKind: 'traffic', period: 'day' }),
  };
}

async function assertReadingsHttp(
  pat: Awaited<ReturnType<typeof createPatContext>>,
  ids: { widgetId: number; reportId: number },
): Promise<void> {
  const get = (url: string) =>
    pat.app.inject({ method: 'GET', url, headers: { cookie: pat.cookie } });
  for (const [url, status] of [
    ['/api/v1/ai-workbench/outputs/999999/readings', 404],
    ['/api/v1/ai-workbench/outputs/abc/readings', 422],
    ['/api/v1/ai-workbench/outputs/0/readings', 422],
    ['/api/v1/ai-workbench/outputs/999999/readings?range=1h', 422],
  ] as Array<[string, number]>) {
    const response = await get(url);
    assert.equal(response.statusCode, status, `${url} ${status}`);
    assertNoStore(response, `${url} ${status}`);
  }
  const widgetRes = await get(`/api/v1/ai-workbench/outputs/${ids.widgetId}/readings`);
  assert.equal(widgetRes.statusCode, 200);
  assert.match(String(widgetRes.headers['cache-control'] ?? ''), /no-store/);
  const view = (widgetRes.json() as { data: Record<string, unknown> }).data;
  assert.equal(view.range, '1h');
  assert.equal((view.metrics as unknown[]).length, 2);
  assert.equal(JSON.stringify(view).includes('http'), false);
  const wrong = await get(`/api/v1/ai-workbench/outputs/${ids.reportId}/readings`);
  assert.equal(wrong.statusCode, 422);
  assertNoStore(wrong, '非看板组件 422');
  assert.equal(
    (wrong.json() as { error?: { message?: string } }).error?.message,
    '该产出不是看板组件',
  );
}

async function assertForensicsBadQueries(
  pat: Awaited<ReturnType<typeof createPatContext>>,
): Promise<void> {
  for (const bad of FORENSICS_BAD_QUERIES) {
    const res = await pat.app.inject({
      method: 'GET',
      url: bad,
      headers: { cookie: pat.cookie },
    });
    assert.equal(res.statusCode, 422, `${bad} 422`);
    assertNoStore(res, `${bad} 422`);
  }
}

test('AC-07 / AC-09 HTTP：读数与 7 取证路由 Cookie-only、no-store、参数与错误态', async (t) => {
  const pat = await createPatContext(t);
  const readonly = await pat.createToken({ name: 'ro', permission: 'readonly' });
  const readwrite = await pat.createToken({ name: 'rw', permission: 'readwrite' });
  await assertHttpAuthCookieOnly(pat, [readonly, readwrite]);
  const ids = seedHttpOutputs(pat.db);
  await assertReadingsHttp(pat, ids);
  await assertForensicsBadQueries(pat);
});

test('AC-02-5 详情派生显示：悬空关联事件返回 sourceEventLabel 且 200 不报错', async (t) => {
  const pat = await createPatContext(t);
  const now = Date.now();
  const insert = pat.db.prepare(
    `INSERT INTO ai_workbench_outputs (type, title, definition, schedule, delivery, enabled, created_by, created_at, updated_at)
     VALUES ('postmortem', '悬空事件复盘', ?, NULL, '{}', 0, 'proposal', ?, ?)`,
  );
  const id = Number(
    (
      insert.run(JSON.stringify({ markdown: '# 复盘', sourceEventId: 999999 }), now, now) as {
        lastInsertRowid: number | bigint;
      }
    ).lastInsertRowid,
  );
  const response = await pat.app.inject({
    method: 'GET',
    url: `/api/v1/ai-workbench/outputs/${id}`,
    headers: { cookie: pat.cookie },
  });
  assert.equal(response.statusCode, 200, '悬空引用详情 200');
  assertNoStore(response, '详情 200');
  const data = (response.json() as { data: Record<string, unknown> }).data;
  assert.equal(data.sourceEventLabel, '关联事件不存在');
  assert.equal(JSON.stringify(data).includes('status_page_events'), false);
  // 无关联事件的看板：派生字段为 null
  const widgetId = seedHttpOutputs(pat.db).widgetId;
  const widget = await pat.app.inject({
    method: 'GET',
    url: `/api/v1/ai-workbench/outputs/${widgetId}`,
    headers: { cookie: pat.cookie },
  });
  assert.equal((widget.json() as { data: Record<string, unknown> }).data.sourceEventLabel, null);
});

test('AC-11 HTTP：references 超过 5 个被契约拒绝 422 且 no-store', async (t) => {
  const pat = await createPatContext(t);
  const created = await pat.app.inject({
    method: 'POST',
    url: '/api/v1/ai-workbench/conversations',
    headers: { cookie: pat.cookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ title: '引用上限测试' }),
  });
  assert.equal(created.statusCode, 201, '会话创建 201');
  const conversationId = (created.json() as { data: { id: number } }).data.id;
  const refs = Array.from({ length: 6 }, (_, index) => ({
    type: 'resource',
    id: String(index + 1),
  }));
  const response = await pat.app.inject({
    method: 'POST',
    url: `/api/v1/ai-workbench/conversations/${conversationId}/messages`,
    headers: { cookie: pat.cookie, 'content-type': 'application/json' },
    payload: JSON.stringify({ content: '引用超限', agent: '通用助手', references: refs }),
  });
  assert.equal(response.statusCode, 422, 'references > 5 拒绝 422');
  assertNoStore(response, 'references > 5 422');
});

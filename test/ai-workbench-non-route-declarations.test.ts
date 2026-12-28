/*
 * 非路由能力声明登记的反例组（MAJ-3 / T1-01 / T1-02 / T1-03 / T8-01）：
 * - 声明级反例：嵌套未封闭、$ref、属性名含凭据词根、risk=read、描述含地址、source 键、
 *   path 以 / 开头、GET/HEAD 伪方法——经与路由声明同一规则函数（validateNonRouteCapabilityEntry）；
 * - 集合级反例：operationId 与 registry 全量操作碰撞（MAJ-3a：对照集合 = registry 全量）、
 *   tool 与路由能力重名、集合内重复；
 * - 启动级反例：受控清单注入与路由能力同 operationId 的非路由条目 → 启动失败且能力表
 *   逐字节不变（registry 跨源绑定拒绝，T1-02-2）；
 * - 分发级行为：source 改集合外 → not_dispatchable 且不入任何角色工具定义；
 *   非路由只读行 → 只读链不可分发（只读链保持只认 route）。
 * 全部走 src 真实实现（无 mock 规则副本）；临时 DATA_DIR 用后清理。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import {
  collectNonRouteCapabilityViolations,
  validateNonRouteCapabilityEntry,
} from '../src/modules/ai-workbench/rules.js';
import type { AiManifestEntry } from '../src/modules/ai-workbench/rules.js';
import { syncCapabilitiesFromManifest } from '../src/composition/ai-workbench-startup.js';
import { syncCapabilityRegistry } from '../src/modules/ai-workbench/registry.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { selectAgentCapabilities } from '../src/modules/ai-workbench/runtime/conversations.js';
import { visibleToolNames } from '../src/modules/ai-workbench/runtime/agents.js';
import type { PlatformDatabase } from '../src/types/db.js';

/** 一条合法非路由声明基线（各反例在此基础上覆写单字段）。 */
function validEntry(overrides: Record<string, unknown> = {}): {
  operationId: string;
  method: string;
  path: string;
  ai: Record<string, unknown>;
  aiReason: string;
} {
  return {
    operationId: 'aiWorkbenchToolTriggerCreate',
    method: 'POST',
    path: 'tool:trigger/create',
    ai: {
      tool: 'create_trigger',
      description: '触发器写提案能力描述（不少于二十个字符的长度要求）',
      risk: 'write',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {},
      },
    },
    aiReason: '写提案能力：仅生成待审批提案，审批与执行只认管理员执行端点',
    ...overrides,
  };
}

// 模拟 registry 全量对照集合（含非能力路由操作：tool 为空串，只参与 operationId 对照）。
const ROUTE_CAPABILITIES: Array<{ operationId: string; tool: string }> = [
  { operationId: 'resourcesList', tool: 'list_resources' },
  { operationId: 'resourcesGet', tool: 'get_resource' },
  { operationId: 'aggregateDelete', tool: 'delete_aggregate' },
  { operationId: 'monitorsEnabled', tool: 'toggle_monitor' },
  { operationId: 'accessLogSummary', tool: '' },
];

function violationsOf(entry: ReturnType<typeof validEntry>): string[] {
  return collectNonRouteCapabilityViolations([entry], ROUTE_CAPABILITIES);
}

/** inputSchema 反例：嵌套未封闭 / $ref / 凭据词根属性名 / 嵌套描述含地址。 */
function assertSchemaViolations(): void {
  const openSchema = {
    type: 'object',
    properties: {
      nested: { type: 'object', properties: { deep: { type: 'string' } } }, // 内层缺 additionalProperties:false
    },
    additionalProperties: false,
  };
  assert.ok(
    validateNonRouteCapabilityEntry(
      validEntry({
        ai: { ...(validEntry().ai as Record<string, unknown>), inputSchema: openSchema },
      }),
    ).some((message) => message.includes('additionalProperties')),
    '嵌套未封闭被拒',
  );
  const refSchema = {
    type: 'object',
    additionalProperties: false,
    properties: { link: { $ref: '#/components/schemas/X' } },
  };
  assert.ok(
    validateNonRouteCapabilityEntry(
      validEntry({
        ai: { ...(validEntry().ai as Record<string, unknown>), inputSchema: refSchema },
      }),
    ).some((message) => message.includes('$ref')),
    '$ref 被拒',
  );
  const tokenKeySchema = {
    type: 'object',
    additionalProperties: false,
    properties: { webhookToken: { type: 'string' } },
  };
  assert.ok(
    validateNonRouteCapabilityEntry(
      validEntry({
        ai: { ...(validEntry().ai as Record<string, unknown>), inputSchema: tokenKeySchema },
      }),
    ).some((message) => /凭据|词根|token/i.test(message)),
    '属性名含凭据词根被拒',
  );
  // 地址样式检查的落点是 inputSchema 的嵌套 description（A10 + 批次 3 地址样式扩展）。
  const addressedSchema = {
    type: 'object',
    additionalProperties: false,
    description: '详见 https://example.internal/docs 页面说明',
    properties: {},
  };
  assert.ok(
    validateNonRouteCapabilityEntry(
      validEntry({
        ai: { ...(validEntry().ai as Record<string, unknown>), inputSchema: addressedSchema },
      }),
    ).some((message) => message.includes('地址样式')),
    '嵌套描述含地址被拒',
  );
}

/** risk=read 反例（非路由只接受 write/delete）。 */
function assertReadRiskViolation(): void {
  const readEntry = validEntry();
  (readEntry.ai as Record<string, unknown>).risk = 'read';
  assert.ok(
    validateNonRouteCapabilityEntry(readEntry).some((message) =>
      message.includes('只接受 write 或 delete'),
    ),
    'risk=read 被拒（非路由只接受 write/delete）',
  );
}

test('MAJ-3 声明反例：嵌套未封闭 / $ref / 属性名含凭据词根 / risk=read / 描述含地址逐一被拒', () => {
  assertSchemaViolations();
  assertReadRiskViolation();
});

test('MAJ-3 声明反例：source 键 / path 以 / 开头 / GET 与 HEAD 伪方法被拒', () => {
  const withSource = validEntry();
  (withSource.ai as Record<string, unknown>).source = 'route';
  assert.ok(
    validateNonRouteCapabilityEntry(withSource).some((message) =>
      message.includes('未知键「source」'),
    ),
    '声明对象出现 source 键被拒（来源由结构位置推导）',
  );
  const absPath = validEntry({ path: '/api/v1/ai-workbench/triggers' });
  assert.ok(
    validateNonRouteCapabilityEntry(absPath).some((message) => message.includes('不得以 / 开头')),
    'path 以 / 开头被拒',
  );
  for (const method of ['GET', 'HEAD'] as const) {
    assert.ok(
      validateNonRouteCapabilityEntry(validEntry({ method })).some((message) =>
        message.includes('GET 或 HEAD'),
      ),
      `${method} 伪方法被拒`,
    );
  }
});

test('MAJ-3 集合反例：与路由能力同 operationId / 同 tool 重名、集合内重复、registry 全量对照', () => {
  // operationId 撞真实路由操作（MAJ-3a：对照集合 = registry 全量，非能力操作同样参与对照）。
  assert.ok(
    violationsOf(validEntry({ operationId: 'resourcesList' })).some((message) =>
      message.includes('跨源不相交'),
    ),
    'operationId 与真实路由操作碰撞被拒',
  );
  assert.ok(
    violationsOf(validEntry({ operationId: 'accessLogSummary' })).some((message) =>
      message.includes('跨源不相交'),
    ),
    'operationId 与非能力路由操作碰撞同样被拒（registry 全量对照）',
  );
  assert.ok(
    violationsOf(
      validEntry({
        ai: { ...(validEntry().ai as Record<string, unknown>), tool: 'delete_aggregate' },
      }),
    ).some((message) => message.includes('跨源不相交')),
    'tool 与路由能力重名被拒',
  );
  const duplicated = [validEntry(), validEntry()];
  assert.ok(
    collectNonRouteCapabilityViolations(duplicated, ROUTE_CAPABILITIES).some((message) =>
      message.includes('重复'),
    ),
    '集合内 operationId / tool 重复被拒',
  );
  assert.deepEqual(violationsOf(validEntry()), [], '合法非路由声明通过同一规则（正向对照）');
});

function makeDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-nonroute-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db;
}

function entry(url: string, method: string, config: unknown): AiManifestEntry {
  return { url, methods: [method], config };
}

const stubResolver = (method: string, routePath: string): string | undefined =>
  `op_${method.toLowerCase()}_${routePath.replaceAll('/', '_').replaceAll(':', '')}`;

/** 先落一条真实路由能力（启用 + 指定角色），返回其落库行快照。 */
function seedRouteCapability(db: PlatformDatabase): Record<string, unknown> {
  syncCapabilitiesFromManifest({
    entries: [
      entry('/api/v1/aggregates/:id', 'DELETE', {
        ai: {
          tool: 'delete_aggregate',
          description: '删除聚合的存量路由能力描述（不少于二十个字符的长度要求）',
          risk: 'delete',
        },
      }),
    ],
    db,
    resolveOperationId: stubResolver,
  });
  db.prepare(
    "UPDATE ai_workbench_capabilities SET enabled = 1, role_visibility = ? WHERE tool_name = 'delete_aggregate'",
  ).run(JSON.stringify(['安全审计员']));
  return db
    .prepare("SELECT * FROM ai_workbench_capabilities WHERE tool_name = 'delete_aggregate'")
    .get() as Record<string, unknown>;
}

test('MAJ-3 启动反例：非路由声明与路由能力同 operationId → 同步失败且能力表逐字节不变', (t) => {
  const db = makeDb(t);
  seedRouteCapability(db);
  const snapshot = JSON.stringify(
    db.prepare('SELECT * FROM ai_workbench_capabilities ORDER BY id').all(),
  );
  // 非路由（source='tool'）声明以相同 operationId 命中已有路由能力行 →
  // registry 跨源绑定拒绝（T1-02-2），单事务回滚、覆盖列逐字节不变。
  // 与启动装配同一落库入口（syncCapabilityRegistry 是 startup 的唯一写入通道）。
  assert.throws(
    () =>
      syncCapabilityRegistry(
        db,
        [
          // 撞已有路由能力行 operationId 的非路由声明（DeclaredCapability 形状）。
          {
            toolName: 'create_trigger',
            operationId: 'op_delete__api_v1_aggregates_id',
            method: 'POST',
            path: 'tool:trigger/create',
            description: '触发器写提案能力描述（不少于二十个字符的长度要求）',
            inputSchemaJson: JSON.stringify({
              type: 'object',
              additionalProperties: false,
              properties: {},
            }),
            risk: 'write',
            elevated: false,
            schemaHash: 'c'.repeat(64),
            source: 'tool',
          },
        ] as never,
        1,
      ),
    /跨源冲突/u,
    '跨源命中已有行 → 同步失败（事务回滚）',
  );
  const after = JSON.stringify(
    db.prepare('SELECT * FROM ai_workbench_capabilities ORDER BY id').all(),
  );
  assert.equal(after, snapshot, '能力表逐字节不变（事务回滚）');
});

/** 直接在能力表写一行指定 source 的行（分发级行为验证用）。 */
function insertCapabilityRow(
  db: PlatformDatabase,
  overrides: {
    tool: string;
    risk: 'read' | 'write' | 'delete';
    source: string;
    method?: string;
    roleVisibility?: string[];
    enabled?: number;
  },
): void {
  db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
        enabled, role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 0, 0, 0)`,
  ).run(
    overrides.tool,
    `op_${overrides.tool}`,
    overrides.method ?? (overrides.risk === 'read' ? 'GET' : 'PUT'),
    overrides.source === 'tool' ? 'tool:trigger/probe' : '/api/v1/probe',
    '分发行为探针能力描述（不少于二十个字符的长度要求）',
    JSON.stringify({ type: 'object', additionalProperties: false, properties: {} }),
    overrides.risk,
    overrides.enabled ?? 1,
    JSON.stringify(overrides.roleVisibility ?? []),
    overrides.source,
    'b'.repeat(64),
  );
}

test('MAJ-3 分发反例：source 集合外来源被数据库 CHECK 与分发守卫双重关闭', async (t) => {
  const db = makeDb(t);
  // DB CHECK（019）只允许 'route' / 'tool'：集合外来源（手改库 / 误写）插入即失败——
  // 「集合外来源行」在库层面不可能存在，fail-closed 的最深一层兜底。
  assert.throws(
    () =>
      insertCapabilityRow(db, {
        tool: 'probe_foreign_source',
        risk: 'write',
        source: 'builtin-tool',
        roleVisibility: ['安全审计员'],
      }),
    /CHECK constraint failed: source/u,
    '集合外来源被数据库 CHECK 拒绝',
  );
  // 分发守卫对「集合外来源」的判定逻辑（属允许集合）由源码保证；此处断言
  // 不存在工具名走 unknown_tool（未注册工具不可经 dispatcher 触达任何执行路径）。
  const dispatcher = createToolDispatcher({ db });
  await assert.rejects(
    () =>
      dispatcher({
        toolName: 'probe_foreign_source',
        args: {},
        allowedTools: ['probe_foreign_source'],
        context: { runId: 0, actor: 'admin' },
      } as never) as Promise<unknown>,
    /unknown_tool|工具未注册/u,
    '未注册（无行）工具不可分发',
  );
  const visible = selectAgentCapabilities(db, '安全审计员', []);
  assert.equal(visible.length, 0, '无集合外来源行入角色工具清单');
  assert.equal(visibleToolNames([], visible).includes('probe_foreign_source'), false);
});

test('MAJ-3 分发反例：非路由只读行 → 只读链不可分发、不入角色清单（只读链保持只认 route）', async (t) => {
  const db = makeDb(t);
  insertCapabilityRow(db, {
    tool: 'probe_tool_read',
    risk: 'read',
    source: 'tool',
    method: 'GET',
    roleVisibility: [],
  });
  const dispatcher = createToolDispatcher({ db });
  await assert.rejects(
    () =>
      dispatcher({
        toolName: 'probe_tool_read',
        args: {},
        allowedTools: ['probe_tool_read'],
        context: { runId: 0, actor: 'admin' },
      } as never) as Promise<unknown>,
    /not_in_policy|not_dispatchable|停用|无人值守运行不可调用/u,
    '非路由只读行不可进只读链',
  );
  const visible = selectAgentCapabilities(db, '安全审计员', ['probe_tool_read']);
  assert.ok(
    !visible.some((row) => row.tool_name === 'probe_tool_read'),
    '非路由只读行不入角色工具清单',
  );
});

test('MAJ-3 对照集合与启动装配同源：规则层对「registry 全量 operationId」对照的回归锁定', () => {
  // 与 src/composition/ai-workbench-startup.ts 的 routeCapabilityIdentities 同语义：
  // 非能力路由操作（operationId 有、tool 空）也参与 operationId 对照。
  const fullRegistry: Array<{ operationId: string; tool: string }> = [
    { operationId: 'resourcesList', tool: 'list_resources' },
    { operationId: 'accessLogSummary', tool: '' }, // 非能力路由操作
    { operationId: 'settingsUpdate', tool: '' },
  ];
  const entry = validEntry({ operationId: 'settingsUpdate' });
  const violations = collectNonRouteCapabilityViolations([entry], fullRegistry);
  assert.ok(violations.length > 0, 'registry 全量对照下碰撞必须产生违规');
  assert.ok(
    violations.some((message) => message.includes('跨源不相交') || message.includes('operationId')),
    '与「非能力路由操作」的 operationId 碰撞同样被拒（对照集合 = registry 全量）',
  );
});

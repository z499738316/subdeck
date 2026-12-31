import type { PlatformDatabase } from '../src/types/db.js';
/*
 * AI 能力注册表扫描与管理接口（AC-02/03/04/05/06，安全 prep T1、T3、T4）：
 * - 受控声明（read / write / write+elevated / delete）落库逐字段一致，无重复行；
 * - 重复扫描幂等、覆盖列保持、声明变更/移除置 stale 不物理删除；
 * - 非法声明启动校验失败：错误含方法/路径/原因、能力表不写入、不静默降级；
 * - 真实构建实例能力表恰为首批 16 行（MIN-2 机器锁定：逐行等于 TOOL_OPERATIONS，
 *   risk 全 read、enabled=1、stale=0）；只读接口仅管理员会话可用；
 * - 等价性断言：每个运行期路由 config.ai 与契约 registry 条目深度相等（T2-01）。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { buildApp } from '../src/composition/fastify-app.js';
import {
  capabilityManifestEntries,
  syncCapabilitiesFromManifest,
} from '../src/composition/ai-workbench-startup.js';
import { listCapabilityRows } from '../src/modules/ai-workbench/registry.js';
import {
  collectAiExposureViolations,
  stripRouteConstraints,
  type AiManifestEntry,
} from '../src/modules/ai-workbench/rules.js';
import {
  isReadonlyListTool,
  TOOL_NAMES,
  TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/schemas.js';
import {
  WRITE_TOOL_NAMES,
  WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/write-schemas.js';
import { TRIGGER_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/trigger-write-schemas.js';
import { AI_WORKBENCH_CAPABILITY_EXCEPTIONS } from '../src/modules/ai-workbench/declaration-rules.js';
import { OUTPUT_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/output-write-schemas.js';
import { CONFIG_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/config-write-schemas.js';
import { BUDGET_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/budget-write-schemas.js';
import { TVBOX_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/tvbox-write-schemas.js';
import { ADOPT_DRAFT_TOOL_NAMES } from '../src/modules/ai-workbench/tools/adopt-write-schemas.js';
import { PLAN_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/plan-write-schemas.js';
import {
  FULL_CHAIN_TABLE_COUNT,
  MIGRATION_LATEST,
  tablesAt,
} from './helpers/structure-baseline.ts';
import { API_ROUTES } from '../src/http/fastify/contracts/index.js';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';
import { createPatContext } from './helpers/pat-app.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 非路由只读特例集合（list_triggers / list_outputs，经单一判定函数派生）。 */
const READONLY_LIST_TOOLS = [...TOOL_NAMES].filter((tool) =>
  isReadonlyListTool(tool, 'read', 'tool'),
);
/** 全部非路由来源工具：触发器五件 + 产出四件 + 只读特例集合。 */
const NON_ROUTE_TOOL_NAMES = [
  ...TRIGGER_WRITE_TOOL_NAMES,
  ...OUTPUT_WRITE_TOOL_NAMES,
  ...CONFIG_WRITE_TOOL_NAMES,
  ...BUDGET_WRITE_TOOL_NAMES,
  ...TVBOX_WRITE_TOOL_NAMES,
  ...ADOPT_DRAFT_TOOL_NAMES,
  ...PLAN_WRITE_TOOL_NAMES,
  ...READONLY_LIST_TOOLS,
];

/** 测试替身 operationId 反查：合成路径 `op_` 前缀；真实 registry 反查用例单独覆盖。 */
const stubResolver = (method: string, path: string): string | undefined =>
  `op_${method.toLowerCase()}_${path.replaceAll('/', '_').replaceAll(':', '')}`;

function declaration(overrides: Record<string, unknown> = {}) {
  return {
    tool: 'list_items',
    description: '按名称与类型检索受管对象列表，返回摘要信息',
    risk: 'read',
    ...overrides,
  };
}

/** B1 受控声明集：read / write / write+elevated / delete 四类 + 不暴露路由。 */
const B1_ENTRIES: AiManifestEntry[] = [
  entry('/api/v1/widgets', 'GET', { ai: declaration() }),
  entry('/api/v1/widgets', 'POST', {
    ai: declaration({
      tool: 'create_widget',
      description: '按模板创建一个受管对象并返回创建后的摘要视图',
      risk: 'write',
    }),
  }),
  entry('/api/v1/widgets/bulk', 'POST', {
    ai: declaration({
      tool: 'bulk_update_widgets',
      description: '批量更新受管对象属性并返回逐项更新结果摘要',
      risk: 'write',
      elevated: true,
    }),
  }),
  entry('/api/v1/widgets/:id', 'DELETE', {
    ai: declaration({
      tool: 'delete_widget',
      description: '删除指定 id 的受管对象，删除前生成审计记录',
      risk: 'delete',
    }),
  }),
  // 不暴露的路由不入表（AC-04-1）；未声明的路由被启动校验拒绝（B6 用例覆盖）。
  entry('/api/v1/widgets/:id', 'GET', { ai: false, aiReason: '内部：仅供前端详情页使用' }),
  entry('/api/v1/widgets/:id/preview', 'POST', {
    ai: false,
    aiReason: '内部：仅供前端预览弹窗使用',
  }),
];

/** 七类非法声明 + 路由形态违规样本（B6–B12 / 安全 prep T1）。 */
const ILLEGAL_CASES: Array<{ name: string; entry: AiManifestEntry; expect: RegExp }> = [
  {
    name: '工具名缺失或不合规',
    entry: entry('/api/v1/widgets', 'GET', {
      ai: { description: '缺少工具名的声明，模型无法引用它', risk: 'read' },
    }),
    expect: /config\.ai\.tool 缺失或不符合命名规则/,
  },
  {
    name: '工具名重复',
    entry: entry('/api/v1/widgets/bulk', 'POST', {
      ai: declaration({
        tool: 'list_items',
        description: '与另一条声明重复的工具名',
        risk: 'write',
      }),
    }),
    expect: /重复/,
  },
  {
    name: '描述不足 20 字',
    entry: entry('/api/v1/widgets', 'GET', { ai: declaration({ description: '太短' }) }),
    expect: /config\.ai\.description 少于 20 字/,
  },
  {
    name: '描述含内部路径',
    entry: entry('/api/v1/widgets', 'GET', {
      ai: declaration({ description: '调用 /api/v1/widgets 返回列表数据' }),
    }),
    expect: /config\.ai 描述含内部路径或敏感词/,
  },
  {
    name: 'risk 非法',
    entry: entry('/api/v1/widgets', 'GET', { ai: declaration({ risk: 'network' }) }),
    expect: /config\.ai\.risk 非法/,
  },
  {
    name: '方法与 risk 不一致（DELETE 标 read）',
    entry: entry('/api/v1/widgets/:id', 'DELETE', { ai: declaration({ tool: 'delete_widget' }) }),
    expect: /risk「read」与 DELETE 方法不一致/,
  },
  {
    name: 'elevated 出现在非 write',
    entry: entry('/api/v1/widgets', 'GET', { ai: declaration({ elevated: true }) }),
    expect: /elevated 只适用于 write/,
  },
  {
    name: 'inputSchema 顶层未封闭',
    entry: entry('/api/v1/widgets', 'GET', {
      ai: declaration({ inputSchema: { type: 'object', properties: { q: { type: 'string' } } } }),
    }),
    expect: /config\.ai\.inputSchema 须为 object 且 additionalProperties=false/,
  },
  {
    name: 'inputSchema 嵌套未封闭',
    entry: entry('/api/v1/widgets', 'GET', {
      ai: declaration({
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: { filter: { type: 'object', properties: {} } },
        },
      }),
    }),
    expect: /嵌套对象未封闭/,
  },
  {
    name: 'inputSchema 含 $ref',
    entry: entry('/api/v1/widgets', 'GET', {
      ai: declaration({
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: { q: { $ref: '#/x' } },
        },
      }),
    }),
    expect: /不允许 \$ref/,
  },
  {
    name: 'inputSchema 属性名为凭据字段',
    entry: entry('/api/v1/widgets', 'GET', {
      ai: declaration({
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: { apiKey: { type: 'string' } },
        },
      }),
    }),
    expect: /属敏感字段/,
  },
  {
    name: '声明落在敏感首段',
    entry: entry('/api/v1/settings/items', 'GET', { ai: declaration() }),
    expect: /首段「settings」属敏感面/,
  },
  {
    name: '声明落在 PAT Cookie-only 形状',
    entry: entry('/api/v1/aggregates/:id/keys', 'POST', { ai: declaration() }),
    expect: /Cookie-only 或只读拒绝面/,
  },
  {
    name: '声明落在敏感子串路径',
    entry: entry('/api/v1/widgets/:id/secrets/reveal', 'GET', { ai: declaration() }),
    expect: /路径含敏感子串/,
  },
  {
    name: '公开路由（auth:false）声明能力',
    entry: entry('/api/v1/widgets', 'GET', { auth: false, ai: declaration() }),
    expect: /公开路由（auth:false）不得声明 AI 能力/,
  },
  {
    name: '外部采集面声明能力',
    entry: entry('/api/v1/hosts/agent/report', 'POST', {
      external: true,
      auth: false,
      ai: declaration(),
    }),
    expect: /外部采集面路由不得携带 config\.ai 声明/,
  },
  {
    name: '多方法路由声明能力',
    entry: {
      url: '/api/v1/widgets/:id',
      methods: ['GET', 'DELETE'],
      config: { ai: declaration() },
    },
    expect: /一条声明只能对应单方法路由/,
  },
  {
    name: '能力不在契约 registry（真实反查）',
    entry: entry('/api/v1/widgets/:id', 'DELETE', {
      ai: declaration({
        tool: 'delete_widget',
        description: '删除指定 id 的受管对象，删除前生成审计记录',
        risk: 'delete',
      }),
    }),
    expect: /路由不在契约 registry 内/,
  },
  {
    name: 'config.ai 写成字符串近似值',
    entry: entry('/api/v1/widgets', 'GET', { ai: 'false' }),
    expect: /config\.ai 只接受严格布尔 false 或非空声明对象/,
  },
  {
    name: 'config.ai 写成空对象',
    entry: entry('/api/v1/widgets', 'GET', { ai: {} }),
    expect: /config\.ai 只接受严格布尔 false 或非空声明对象/,
  },
  // 安全审查返工（MAJ-1 / MAJ-2 / MAJ-3 / MAJ-4）
  {
    name: '非 /api/v1 路由声明能力（插件公共路由）',
    entry: entry('/plugin-api/x/y/call', 'POST', {
      ai: declaration({
        tool: 'call_plugin',
        description: '调用受管对象接口并返回调用结果的完整摘要信息',
        risk: 'write',
      }),
    }),
    expect: /非 \/api\/v1 前缀路由不得携带 config\.ai 声明/,
  },
  {
    name: '非 /api/v1 路由携带 config.ai:false',
    entry: entry('/mcp', 'POST', { ai: false, aiReason: '内部：仅供协议端点使用' }),
    expect: /非 \/api\/v1 前缀路由不得携带 config\.ai 声明/,
  },
  {
    name: '真实上游密钥路径（ai-upstream-keys）声明能力',
    entry: entry('/api/v1/resources/:id/ai-upstream-keys', 'GET', {
      ai: declaration({ tool: 'list_upstream' }),
    }),
    expect: /路径含敏感子串「keys」/,
  },
  {
    name: '聚合创建（请求体可写访问令牌）声明能力',
    entry: entry('/api/v1/aggregates', 'POST', {
      ai: declaration({
        tool: 'create_aggregate',
        description: '按模板创建一个聚合并返回创建后的完整摘要视图',
        risk: 'write',
      }),
    }),
    expect: /请求体可写凭据/,
  },
  {
    name: 'inputSchema 属性名为 key / webhookUrl 变体',
    entry: entry('/api/v1/widgets', 'POST', {
      ai: declaration({
        tool: 'update_widget',
        description: '按模板更新一个受管对象并返回更新后的完整摘要视图',
        risk: 'write',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          properties: { key: { type: 'string' }, webhookUrl: { type: 'string' } },
        },
      }),
    }),
    expect: /属性名「key」属敏感字段/,
  },
];

type SyncFixture = {
  db: ReturnType<typeof initDb>['db'];
  dir: string;
  sync: (entries: AiManifestEntry[]) => ReturnType<typeof syncCapabilitiesFromManifest>;
};

function makeFixture(t: { after(fn: () => unknown): unknown }): SyncFixture {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-cap-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return {
    db,
    dir,
    sync: (entries) =>
      syncCapabilitiesFromManifest({ entries, db, resolveOperationId: stubResolver }),
  };
}

function entry(url: string, method: string, config: unknown): AiManifestEntry {
  return { url, methods: [method], config };
}

/** B1 行断言（从用例主体拆出守 60 行函数上限）：字段逐项、枚举合法、schema JSON。 */
function assertB1Rows(
  fixture: { db: PlatformDatabase },
  rows: ReturnType<typeof listCapabilityRows>,
): void {
  const byTool = new Map(rows.map((row) => [row.toolName, row]));
  const readRow = byTool.get('list_items');
  assert.ok(readRow);
  assert.equal(readRow.operationId, 'op_get__api_v1_widgets');
  assert.equal(readRow.method, 'GET');
  assert.equal(readRow.path, '/api/v1/widgets');
  assert.equal(readRow.risk, 'read');
  assert.equal(readRow.elevated, false);
  assert.equal(readRow.enabled, true);
  assert.equal(readRow.stale, false);
  assert.equal(readRow.source, 'route');
  assert.match(String(readRow.description), /^按名称与类型检索受管对象列表/);
  const bulkRow = byTool.get('bulk_update_widgets');
  assert.ok(bulkRow);
  assert.equal(bulkRow.risk, 'write');
  assert.equal(bulkRow.elevated, true, 'elevated=1 的行 risk 必为 write');
  const deleteRow = byTool.get('delete_widget');
  assert.ok(deleteRow);
  assert.equal(deleteRow.risk, 'delete');
  assert.equal(deleteRow.elevated, false);
  for (const row of rows) {
    assert.ok(['read', 'write', 'delete'].includes(row.risk), 'risk 枚举合法');
  }
  // input_schema 落库为 JSON 文本且可解析（无环境派生值）。
  const rawSchema = fixture.db
    .prepare('SELECT input_schema FROM ai_workbench_capabilities WHERE tool_name = ?')
    .get('list_items') as { input_schema: string };
  assert.deepEqual(JSON.parse(rawSchema.input_schema), {
    type: 'object',
    additionalProperties: false,
    properties: {},
  });
}

test('AC-02/B1/B2：四类声明落库逐字段一致，无重复行，枚举合法', (t) => {
  const fixture = makeFixture(t);
  const entries = B1_ENTRIES;
  const result = fixture.sync(entries);
  // Phase 2 批 1 起：非路由触发器声明随同一同步落库（N1），路由部分仍按输入条数。
  // Phase 3 批 1 翻转（原意图：路由 4 + 非路由 6；新断言：+ 产出四件 + list_outputs，
  // 非路由 = 触发器五件 + 产出四件 + 只读特例集合）。
  const expectedInserted = 4 + NON_ROUTE_TOOL_NAMES.length;
  assert.deepEqual(
    { ...result, staled: 0 },
    { inserted: expectedInserted, updated: 0, unchanged: 0, staled: 0 },
  );
  const rows = listCapabilityRows(fixture.db);
  assert.equal(rows.length, expectedInserted);
  assert.deepEqual(
    rows
      .filter((row) => row.source === 'route')
      .map((row) => row.toolName)
      .sort(),
    ['bulk_update_widgets', 'create_widget', 'delete_widget', 'list_items'],
  );
  assert.deepEqual(
    rows
      .filter((row) => row.source === 'tool')
      .map((row) => row.toolName)
      .sort(),
    [...NON_ROUTE_TOOL_NAMES].sort(),
    '非路由来源行 = 触发器五件 + 产出四件 + 配置回滚两件 + 预算管家四件 + 只读特例集合（list_triggers / list_outputs）',
  );
  assertB1Rows(fixture, rows);
});

test('AC-03/B3：重复扫描幂等，三个覆盖列保持改写后的值（T3-04-2）', (t) => {
  const fixture = makeFixture(t);
  const entries = [
    entry('/api/v1/widgets', 'GET', { ai: declaration() }),
    entry('/api/v1/widgets/:id', 'DELETE', {
      ai: declaration({
        tool: 'delete_widget',
        description: '删除指定 id 的受管对象，删除前生成审计记录',
        risk: 'delete',
      }),
    }),
  ];
  fixture.sync(entries);
  fixture.db
    .prepare(
      `UPDATE ai_workbench_capabilities
       SET enabled = 0, description_override = '管理员自定义描述', role_visibility = '["安全审计员"]'
       WHERE tool_name = 'delete_widget'`,
    )
    .run();
  const before = fixture.db
    .prepare('SELECT id, updated_at FROM ai_workbench_capabilities WHERE tool_name = ?')
    .get('delete_widget') as { id: number; updated_at: number };
  const result = fixture.sync(entries);
  assert.deepEqual(result, {
    inserted: 0,
    updated: 0,
    // Phase 3 批 1 翻转（非路由集合随同一同步落库）。
    unchanged: 2 + NON_ROUTE_TOOL_NAMES.length,
    staled: 0,
  });
  const row = fixture.db
    .prepare(
      'SELECT id, enabled, description_override, role_visibility, stale, updated_at FROM ai_workbench_capabilities WHERE tool_name = ?',
    )
    .get('delete_widget') as {
    id: number;
    enabled: number;
    description_override: string;
    role_visibility: string;
    stale: number;
    updated_at: number;
  };
  assert.equal(row.id, before.id, '行数与主键不变');
  assert.equal(row.enabled, 0, '覆盖列 enabled 保持');
  assert.equal(row.description_override, '管理员自定义描述');
  assert.equal(row.role_visibility, '["安全审计员"]');
  assert.equal(row.stale, 0, '声明未变不置 stale');
  assert.equal(row.updated_at, before.updated_at, '派生列与时间戳不变');
});

test('AC-03/B4：声明变更仍是同一行，派生列更新、stale=1、覆盖列不变', (t) => {
  const fixture = makeFixture(t);
  const entries = [entry('/api/v1/widgets', 'GET', { ai: declaration() })];
  fixture.sync(entries);
  fixture.db
    .prepare('UPDATE ai_workbench_capabilities SET enabled = 0 WHERE tool_name = ?')
    .run('list_items');
  const before = fixture.db
    .prepare('SELECT id, schema_hash FROM ai_workbench_capabilities WHERE tool_name = ?')
    .get('list_items') as { id: number; schema_hash: string };
  const changed = [
    entry('/api/v1/widgets', 'GET', {
      ai: declaration({ description: '按名称与类型检索受管对象列表，返回完整明细视图' }),
    }),
  ];
  const result = fixture.sync(changed);
  assert.deepEqual(result, {
    inserted: 0,
    updated: 1,
    // Phase 3 批 1 翻转（非路由集合）。
    unchanged: NON_ROUTE_TOOL_NAMES.length,
    staled: 0,
  });
  const row = fixture.db
    .prepare(
      'SELECT id, description, schema_hash, stale, enabled FROM ai_workbench_capabilities WHERE operation_id = ?',
    )
    .get('op_get__api_v1_widgets') as {
    id: number;
    description: string;
    schema_hash: string;
    stale: number;
    enabled: number;
  };
  assert.equal(row.id, before.id, '仍是同一行');
  assert.match(row.description, /完整明细视图/);
  assert.notEqual(row.schema_hash, before.schema_hash, 'schema_hash 变化');
  assert.equal(row.stale, 1, '声明变更置 stale');
  assert.equal(row.enabled, 0, '覆盖列不变');
});

test('AC-03/B5：声明移除行保留、stale=1、不物理删除（K4：无清除路径）', (t) => {
  const fixture = makeFixture(t);
  fixture.sync([
    entry('/api/v1/widgets', 'GET', { ai: declaration() }),
    entry('/api/v1/widgets/:id', 'DELETE', {
      ai: declaration({
        tool: 'delete_widget',
        description: '删除指定 id 的受管对象，删除前生成审计记录',
        risk: 'delete',
      }),
    }),
  ]);
  const result = fixture.sync([entry('/api/v1/widgets', 'GET', { ai: declaration() })]);
  assert.equal(result.staled, 1);
  const rows = listCapabilityRows(fixture.db);
  assert.equal(
    rows.length,
    2 + NON_ROUTE_TOOL_NAMES.length,
    '行保留不物理删除（非路由集合 21 条）',
  );
  const removed = rows.find((row) => row.toolName === 'delete_widget');
  assert.ok(removed);
  assert.equal(removed.stale, true);
});

test('B6–B12/T1：七类非法声明 + 路由形态违规逐一启动失败，能力表零写入', (t) => {
  for (const [index, item] of ILLEGAL_CASES.entries()) {
    const fixture = makeFixture(t);
    const useRealResolver = item.expect.source.includes('契约 registry');
    const run = () =>
      syncCapabilitiesFromManifest({
        entries: [entry('/api/v1/widgets', 'GET', { ai: declaration() }), item.entry],
        db: fixture.db,
        ...(useRealResolver ? {} : { resolveOperationId: stubResolver }),
      });
    assert.throws(run, item.expect, `用例 ${index + 1}（${item.name}）应拒绝启动`);
    const count = fixture.db
      .prepare('SELECT COUNT(*) AS n FROM ai_workbench_capabilities')
      .get() as { n: number };
    assert.equal(count.n, 0, `用例 ${index + 1}（${item.name}）能力表零写入（先校验后落库）`);
  }
});

test('AC-05：错误信息含方法与路由、可定位到声明所在处', () => {
  const violations = collectAiExposureViolations([
    { method: 'DELETE', path: '/api/v1/widgets/:id', ai: declaration({ tool: 'delete_widget' }) },
  ]);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /^DELETE \/api\/v1\/widgets\/:id：/);
  assert.match(violations[0], /方法不一致/);
});

test('AC-04/C8/C9：真实构建实例能力表恰为首批 16 行（MIN-2 机器锁定）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-real-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({ db, dataDir: dir, failWithoutDb: true });
  try {
    const result = syncCapabilitiesFromManifest({
      entries: capabilityManifestEntries(app.routeManifest),
      db,
    });
    const total = TOOL_NAMES.length + WRITE_TOOL_NAMES.length;
    assert.deepEqual(result, { inserted: total, updated: 0, unchanged: 0, staled: 0 });
    const rows = listCapabilityRows(db);
    assert.equal(rows.length, total, '能力表恰为锁定清单行数（多一少一即红）');
    const byTool = new Map(rows.map((row) => [row.toolName, row]));
    assert.deepEqual(
      [...byTool.keys()].sort(),
      [...TOOL_NAMES, ...WRITE_TOOL_NAMES].sort(),
      '能力表 = 只读清单全量 + 写/删除 14（analyze_mihomo_rules 批次 6 并入只读清单）',
    );
    for (const tool of TOOL_NAMES) {
      const row = byTool.get(tool);
      assert.ok(row, `首批工具 ${tool} 必须落库`);
      const identity = TOOL_OPERATIONS[tool];
      assert.equal(row.method, identity.method);
      assert.equal(row.path, identity.path, `${tool} 的路径与 TOOL_OPERATIONS 一致`);
      assert.equal(row.risk, 'read', '只读能力 risk 必为 read');
      const readonlyList = isReadonlyListTool(tool, 'read', 'tool');
      // Phase 3 批 1：非路由只读特例集合（list_triggers / list_outputs）首轮默认停用
      // （暴露面不自动扩大）；其余只读能力首轮扫描默认启用。
      assert.equal(
        row.enabled,
        readonlyList ? false : true,
        readonlyList ? `${tool} 默认停用（非路由只读特例）` : '只读能力首轮扫描默认启用',
      );
      assert.equal(row.stale, false, '首轮扫描无移除标记');
      assert.equal(row.elevated, false);
      assert.equal(row.source, readonlyList ? 'tool' : 'route');
    }
    for (const tool of WRITE_TOOL_NAMES) {
      const row = byTool.get(tool);
      assert.ok(row, `写能力 ${tool} 必须落库`);
      const identity = WRITE_TOOL_OPERATIONS[tool];
      assert.equal(row.method, identity.method);
      assert.equal(row.path, identity.path, `${tool} 的路径与 WRITE_TOOL_OPERATIONS 一致`);
      assert.equal(row.risk, identity.risk, `写能力 ${tool} 风险等级取身份`);
      assert.equal(row.enabled, false, '写 / 删除能力首次落库默认停用（fail-closed，助理裁决 1）');
      assert.equal(row.stale, false);
      // source 按声明的来源逐行断言（T8-03）：路由承载 'route'；触发器四件 'tool'。
      assert.equal(row.source, identity.source, `${tool} 的来源取身份`);
    }
  } finally {
    await app.close?.();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('T2-01：等价性断言——运行期 config.ai 与契约 registry 条目深度相等', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-equiv-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  const app = await buildApp({ db, dataDir: dir, failWithoutDb: true });
  try {
    const manifest = capabilityManifestEntries(app.routeManifest);
    const runtime = manifest.filter(
      (item) =>
        item.url.startsWith('/api/v1/') &&
        !(item.config && (item.config as Record<string, unknown>).external === true),
    );
    const registry = new Map(API_ROUTES.map((route) => [`${route.method} ${route.path}`, route]));
    let matched = 0;
    for (const item of runtime) {
      const method = item.methods.map((value) => String(value).toUpperCase());
      const canonical = stripRouteConstraints(item.url);
      for (const itemMethod of method.filter((value) => value !== 'HEAD')) {
        const meta = registry.get(`${itemMethod} ${canonical}`);
        assert.ok(meta, `运行期路由 ${itemMethod} ${canonical} 必须在契约 registry 内`);
        const config = (item.config ?? {}) as Record<string, unknown>;
        assert.deepEqual(
          config.ai,
          meta.ai,
          `${itemMethod} ${canonical} 的 config.ai 与 registry.ai 深度相等`,
        );
        assert.equal(config.aiReason, meta.aiReason, `${itemMethod} ${canonical} 理由一致`);
        matched += 1;
      }
    }
    assert.equal(matched, API_ROUTES.length, 'registry 每个操作都有等价的运行期声明');
  } finally {
    await app.close?.();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function isWorkbenchExceptionRow(row: { path: string; toolName: string }): boolean {
  if (!row.path.startsWith('/api/v1/ai-workbench')) return true;
  return AI_WORKBENCH_CAPABILITY_EXCEPTIONS.some(
    (entry) => entry.path === row.path && entry.tool === row.toolName,
  );
}

test('AC-06/C1–C3/C6：只读接口鉴权矩阵、空态与负面断言', async (t) => {
  const pat = await createPatContext(t);
  const readonlyToken = await pat.createToken({ name: 'ro', permission: 'readonly' });
  const readwriteToken = await pat.createToken({ name: 'rw', permission: 'readwrite' });
  const url = '/api/v1/ai-workbench/capabilities';

  const anonymous = await pat.inject('GET', url);
  assert.equal(anonymous.statusCode, 401, '未登录 401');

  const roPat = await pat.inject('GET', url, {
    headers: { authorization: `Bearer ${readonlyToken.token}` },
  });
  assert.equal(roPat.statusCode, 403, '只读 PAT 403');
  const rwPat = await pat.inject('GET', url, {
    headers: { authorization: `Bearer ${readwriteToken.token}` },
  });
  assert.equal(rwPat.statusCode, 403, '读写 PAT 403');

  const { app, dir } = await createB3aApp();
  t.after(async () => closeB3a({ app, dir }));
  const { cookie } = await setupAdmin(app);
  const admin = await app.inject({ method: 'GET', url, headers: { cookie } });
  assert.equal(admin.statusCode, 200, '管理员会话 200');
  assert.match(String(admin.headers['cache-control'] || ''), /no-store/);
  const body = JSON.parse(admin.payload) as { data: unknown[] };
  assert.deepEqual(body.data, [], '空态返回 200 与空数组');

  // 未注册子路径走标准 JSON 404（无 SPA fallback，T4-04）。
  const missing = await app.inject({
    method: 'GET',
    url: '/api/v1/ai-workbench/other',
    headers: { cookie },
  });
  assert.equal(missing.statusCode, 404);

  // 自身负面断言：接口路由不入能力表；能力表恰为首批清单。
  const { db } = initDb({ dataDir: dir });
  try {
    syncCapabilitiesFromManifest({
      entries: capabilityManifestEntries(app.routeManifest),
      db,
    });
    const rows = listCapabilityRows(db);
    assert.equal(
      rows.length,
      TOOL_NAMES.length + WRITE_TOOL_NAMES.length,
      '真实实例能力表恰为锁定清单行数',
    );
    assert.ok(
      rows.every(isWorkbenchExceptionRow),
      '工作台自身路由不入能力表（仅精确例外清单：知识检索 + 7 取证）',
    );
  } finally {
    db.close();
  }
});

test('T3-04-4：本批不提供按 tool_name 取可调用能力的查询函数', () => {
  const source = fs.readFileSync(
    path.join(REPO_ROOT, 'src/modules/ai-workbench/registry.ts'),
    'utf8',
  );
  assert.ok(
    !/function\s+\w*[Cc]allable|getCapabilityByToolName/.test(source),
    '不得提供可调用能力查询',
  );
  assert.ok(
    !source.includes('stale = 0 AND enabled = 1'),
    '不得内置可调用过滤（批次 2 运行时自行实现）',
  );
});

test('结构基线对齐：迁移链与全链表数从基线读取，不硬编码', () => {
  assert.equal(FULL_CHAIN_TABLE_COUNT, tablesAt(MIGRATION_LATEST), '全链表数 = 最新版本表数');
});

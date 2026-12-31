/*
 * MIN-2 能力集合机器锁定（AI 工作台 Phase 1 批次 2，安全 prep T7-05）：
 * - openapi 中 x-ai 为对象（能力声明）的操作集合 == TOOL_OPERATIONS 映射集合（恰 16，多一少一即红）；
 * - 每条声明 risk=read、方法 GET、tool 名唯一且等于 schemas 的键，整条声明与 schemas 常量深度相等；
 * - 结构基线 routes.aiCapabilityOperations 与该集合排序后相等（数量一律从文件读取，不写死）；
 * - /api/v1/ai-workbench 前缀全部操作 x-ai === false（A8-b 防漂移不回归）；
 * - 15 个存量操作与 git HEAD 双向锁定：剥离声明后契约形状零变化，声明（x-ai）本身与 HEAD 相等
 *   （2026-12-26 幂等化：原「HEAD 不应已有声明」是一次性断言，本批合入后在任意含声明的 HEAD 上永久失败）。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_OPERATIONS,
  type ToolName,
} from '../src/modules/ai-workbench/tools/schemas.js';
import {
  WRITE_TOOL_OPERATIONS,
  WRITE_TOOL_DESCRIPTIONS,
  WRITE_TOOL_INPUT_SCHEMAS,
  type WriteToolName,
} from '../src/modules/ai-workbench/tools/write-schemas.js';
import { TRIGGER_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/trigger-write-schemas.js';
import { READONLY_LIST_TOOL_NAMES } from '../src/modules/ai-workbench/tools/schemas.js';
import type { PlatformDatabase } from '../src/types/db.js';
import { collectNonRouteCapabilityViolations } from '../src/modules/ai-workbench/rules.js';
import { AI_WORKBENCH_CAPABILITY_EXCEPTIONS } from '../src/modules/ai-workbench/declaration-rules.js';
import {
  capabilitySchemaHash,
  syncCapabilityRegistry,
} from '../src/modules/ai-workbench/registry.js';
import { nonRouteDeclaredCapabilities } from '../src/modules/ai-workbench/declaration-non-route.js';
import { OUTPUT_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/output-write-schemas.js';
import { CONFIG_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/config-write-schemas.js';
import { BUDGET_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/budget-write-schemas.js';
import { TVBOX_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/tvbox-write-schemas.js';
import { ADOPT_DRAFT_TOOL_NAMES } from '../src/modules/ai-workbench/tools/adopt-write-schemas.js';
import { PLAN_WRITE_TOOL_NAMES } from '../src/modules/ai-workbench/tools/plan-write-schemas.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import os from 'node:os';
import { summarizeAccessLogs } from '../src/modules/ai-workbench/tools/access-summary.js';
import { AI_WORKBENCH_PROPOSAL_SCHEMAS } from '../src/http/fastify/contracts/ai-workbench-proposals-contracts.js';
import { closeB3a, createB3aApp, setupAdmin } from './helpers/b3a-app.ts';

type SchemaNode = {
  type?: string | string[];
  anyOf?: SchemaNode[];
  items?: SchemaNode;
  additionalProperties?: SchemaNode | boolean;
  properties?: Record<string, SchemaNode>;
  maxProperties?: number;
};

/** 标量叶值：string / number / boolean / null 四型联合。 */
function isScalarLeaf(schema: SchemaNode | boolean | undefined): boolean {
  if (!schema || typeof schema !== 'object') return false;
  const type = schema.type;
  return Array.isArray(type) && [...type].sort().join(',') === 'boolean,null,number,string';
}

/** 嵌套值层：标量 | 标量数组 | 标量值对象（叶值标量化，不允许再向下嵌套）。 */
function isNestedValue(schema: SchemaNode | boolean | undefined): boolean {
  if (!schema || typeof schema !== 'object' || !Array.isArray(schema.anyOf)) return false;
  const [scalar, array, object] = schema.anyOf;
  return (
    schema.anyOf.length === 3 &&
    isScalarLeaf(scalar) &&
    array?.type === 'array' &&
    isScalarLeaf(array.items) &&
    object?.type === 'object' &&
    isScalarLeaf(object.additionalProperties)
  );
}

/** 顶层附加键值层：标量 | 嵌套值数组 | 嵌套值对象（before/after/willCreate/budget/fields）。 */
function isRecordValue(schema: SchemaNode | boolean | undefined): boolean {
  if (!schema || typeof schema !== 'object' || !Array.isArray(schema.anyOf)) return false;
  const [scalar, array, object] = schema.anyOf;
  return (
    schema.anyOf.length === 3 &&
    isScalarLeaf(scalar) &&
    array?.type === 'array' &&
    isNestedValue(array.items) &&
    object?.type === 'object' &&
    object.additionalProperties !== undefined &&
    isNestedValue(object.additionalProperties)
  );
}

/** 写参数 schema 的值嵌套深度（标量 0；数组/对象逐层 +1）。 */
function valueDepth(schema: SchemaNode): number {
  if (schema.type === 'array') return 1 + valueDepth(schema.items ?? {});
  if (schema.type === 'object') {
    const children = Object.values(schema.properties ?? {});
    return 1 + (children.length ? Math.max(...children.map(valueDepth)) : 0);
  }
  return 0;
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OPENAPI_PATH = path.join(REPO_ROOT, 'contracts', 'openapi.json');
const BASELINE_PATH = path.join(REPO_ROOT, '.quality', 'structure-baseline.json');
/** 本批新建的只读接口在 HEAD 无对应操作，剥离比对按其余 15 条执行。 */
const NEW_SUMMARY_PATH = '/api/v1/logs/access/summary';

type OpenApiOperation = Record<string, unknown>;
type OpenApiDoc = { paths?: Record<string, Record<string, OpenApiOperation>> };

function loadJson(file: string): OpenApiDoc {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as OpenApiDoc;
}

/** 工具身份（Fastify `:id` 形状）→ OpenAPI `{id}` 形状，与生成器同法。 */
function toOpenApiPath(toolPath: string): string {
  return toolPath.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

/**
 * 工具 → `METHOD {path}`（OpenAPI 路径形状）：路由承载部分（只读全量 + 写/删除的
 * source==='route' 条目）。非路由声明（触发器四件，N1）不经 openapi paths，
 * 由 MIN-2-N1 用例单独锁定——多一少一即红的两半各自成立。
 */
function expectedCapabilityEntries(): Map<string, ToolName | WriteToolName> {
  const entries = new Map<string, ToolName | WriteToolName>();
  for (const [tool, operation] of Object.entries(TOOL_OPERATIONS)) {
    // 批次 3 翻转（T-L-02）：list_triggers 为非路由只读特例（path 非 URL 形态），
    // 不进 openapi 路由能力集合——在 x-ai-non-route-capabilities 扩展里锁定。
    if (!operation.path.startsWith('/')) continue;
    entries.set(`${operation.method} ${toOpenApiPath(operation.path)}`, tool as ToolName);
  }
  for (const [tool, operation] of Object.entries(WRITE_TOOL_OPERATIONS)) {
    if (operation.source !== 'route') continue;
    entries.set(`${operation.method} ${toOpenApiPath(operation.path)}`, tool as WriteToolName);
  }
  return entries;
}

function isWriteTool(tool: unknown): tool is WriteToolName {
  return typeof tool === 'string' && tool in WRITE_TOOL_OPERATIONS;
}

/** 每个能力声明的期望值：只读 = {tool, description, risk:'read', inputSchema}；写按身份带 risk/elevated。 */
function expectedDeclaration(tool: ToolName | WriteToolName): Record<string, unknown> {
  if (isWriteTool(tool)) {
    const identity = WRITE_TOOL_OPERATIONS[tool];
    return {
      tool,
      description: WRITE_TOOL_DESCRIPTIONS[tool],
      risk: identity.risk,
      ...(identity.risk === 'write' && identity.elevated ? { elevated: true } : {}),
      inputSchema: WRITE_TOOL_INPUT_SCHEMAS[tool],
    };
  }
  return {
    tool,
    description: TOOL_DESCRIPTIONS[tool],
    risk: 'read',
    inputSchema: TOOL_INPUT_SCHEMAS[tool],
  };
}

/** openapi 中 x-ai 为对象（能力声明）的操作集合：`METHOD {path}` → 操作对象。 */
function actualCapabilityEntries(doc: OpenApiDoc): Map<string, OpenApiOperation> {
  const entries = new Map<string, OpenApiOperation>();
  for (const [routePath, item] of Object.entries(doc.paths ?? {})) {
    for (const [method, operation] of Object.entries(item ?? {})) {
      const ai = operation?.['x-ai'];
      if (ai && typeof ai === 'object') {
        entries.set(`${method.toUpperCase()} ${routePath}`, operation);
      }
    }
  }
  return entries;
}

/** 剥离单操作上的 AI 暴露扩展字段（批次 1 的 false 与批次 2 的对象一并剥离）。 */
function stripAiDeclaration(operation: OpenApiOperation): OpenApiOperation {
  const rest = { ...operation };
  delete rest['x-ai'];
  delete rest['x-ai-reason'];
  return rest;
}

test('MIN-2：openapi 路由能力声明集合恰为锁定清单（只读 + 路由写/删除，多一少一即红）', () => {
  const doc = loadJson(OPENAPI_PATH);
  const expected = [...expectedCapabilityEntries().keys()].sort();
  const actual = [...actualCapabilityEntries(doc).keys()].sort();
  assert.deepEqual(actual, expected);
  // 契约中路径含 triggers 的操作恰为两个 GET（AC-03-5 负面断言：触发器无独立写端点）。
  const triggerOps = [];
  for (const [routePath, item] of Object.entries(doc.paths ?? {})) {
    if (!routePath.includes('trigger')) continue;
    for (const [method, operation] of Object.entries(item ?? {})) {
      triggerOps.push(
        `${method.toUpperCase()} ${routePath}:${String(operation?.operationId ?? '')}`,
      );
    }
  }
  assert.deepEqual(
    triggerOps.sort(),
    [
      'GET /api/v1/ai-workbench/triggers:aiWorkbenchTriggerList',
      'GET /api/v1/ai-workbench/triggers/{id}:aiWorkbenchTriggerGet',
    ].sort(),
  );
  const summary = doc.paths?.[NEW_SUMMARY_PATH]?.get;
  assert.ok(summary, '本批新建的访问日志汇总只读接口必须存在于契约');
  assert.equal(summary.operationId, 'accessLogSummary');
});

/** 非路由声明扩展的期望值（与常量派生深度相等；N1 单一事实来源）。
 * Phase 3 批 1 泛化：非路由写 / 删除工具 = 全部 source='tool' 的写工具（触发器五件 +
 * 产出四件）；非路由只读特例集合 = READONLY_LIST_TOOL_NAMES（list_triggers / list_outputs）。 */
function expectedNonRouteEntry(tool: WriteToolName): Record<string, unknown> {
  const identity = WRITE_TOOL_OPERATIONS[tool];
  const ai: Record<string, unknown> = {
    tool,
    description: WRITE_TOOL_DESCRIPTIONS[tool],
    risk: identity.risk,
    inputSchema: WRITE_TOOL_INPUT_SCHEMAS[tool],
  };
  if (identity.risk === 'write' && identity.elevated) ai.elevated = true;
  return {
    operationId: identity.operationId,
    method: identity.method,
    path: identity.path,
    ai,
  };
}

function expectedNonRouteWriteTools(): WriteToolName[] {
  return (Object.entries(WRITE_TOOL_OPERATIONS) as Array<[WriteToolName, { source: string }]>)
    .filter(([, identity]) => identity.source === 'tool')
    .map(([tool]) => tool);
}

function expectedReadonlyListEntry(tool: string): Record<string, unknown> {
  const identity = TOOL_OPERATIONS[tool as ToolName];
  return {
    operationId: identity.operationId,
    method: identity.method,
    path: identity.path,
    ai: {
      tool,
      description: TOOL_DESCRIPTIONS[tool as ToolName],
      risk: 'read',
      inputSchema: TOOL_INPUT_SCHEMAS[tool as ToolName],
    },
  };
}

function assertNonRouteExtensions(extensions: Array<Record<string, unknown>>): void {
  // Phase 3 批 1 翻转（原意图：触发器五件 + list_triggers；新断言：非路由写 / 删除全部 +
  // 只读特例集合，共 11 条非路由声明，多一少一即红）。
  const writeTools = expectedNonRouteWriteTools();
  assert.equal(
    extensions.length,
    writeTools.length + READONLY_LIST_TOOL_NAMES.length,
    '非路由声明 = 全部 source=tool 写 / 删除工具 + 只读特例集合，多一少一即红',
  );
  const expected = [
    ...writeTools.map((tool) => expectedNonRouteEntry(tool)),
    ...READONLY_LIST_TOOL_NAMES.map((tool) => expectedReadonlyListEntry(tool)),
  ].sort((a, b) => String(a.operationId).localeCompare(String(b.operationId)));
  const actual = extensions
    .map((entry) => ({
      operationId: entry.operationId,
      method: entry.method,
      path: entry.path,
      ai: entry.ai as Record<string, unknown>,
    }))
    .sort((a, b) => String(a.operationId).localeCompare(String(b.operationId)));
  assert.deepEqual(actual, expected, '扩展与常量派生深度相等（含 ai-reason 另比）');
  const allowedTools = new Set<string>([...writeTools, ...READONLY_LIST_TOOL_NAMES]);
  for (const entry of extensions) {
    const tool = (entry.ai as { tool?: string }).tool;
    assert.ok(tool && allowedTools.has(tool), '扩展 tool 必须在非路由写工具或只读特例集合内');
    assert.equal(typeof entry['ai-reason'], 'string');
    assert.ok(String(entry['ai-reason']).length >= 8, '非路由声明的理由过短');
  }
}

/** 同一规则校验 + 跨源不相交（对照集合从 openapi 派生）。 */
function assertNonRouteRulePasses(
  extensions: Array<Record<string, unknown>>,
  doc: OpenApiDoc,
): void {
  // MAJ-3a 复验残留①：对照集合扩为红线级——registry 全量 operationId（含非能力操作，
  // tool 记空串只参与 operationId 对照），与启动装配 / check.ts 同语义。
  const routeCapabilities: Array<{ operationId: string; tool: string }> = [];
  for (const item of Object.values(doc.paths ?? {})) {
    for (const operation of Object.values(item ?? {})) {
      const ai = (operation as { 'x-ai'?: unknown })?.['x-ai'];
      const tool =
        ai && typeof ai === 'object' && typeof (ai as { tool?: unknown }).tool === 'string'
          ? (ai as { tool: string }).tool
          : '';
      routeCapabilities.push({
        operationId: String((operation as { operationId?: unknown }).operationId ?? ''),
        tool,
      });
    }
  }
  assert.deepEqual(
    collectNonRouteCapabilityViolations(
      extensions.map((entry) => ({
        operationId: String(entry.operationId ?? ''),
        method: String(entry.method ?? ''),
        path: String(entry.path ?? ''),
        ai: entry.ai,
        aiReason: entry['ai-reason'],
      })),
      routeCapabilities,
    ),
    [],
    '非路由声明必须通过启动/门禁同一集合级校验',
  );
}

/** 结构基线非路由键与扩展排序后相等（机器锁定的非路由半边）。 */
function assertNonRouteBaseline(extensions: Array<Record<string, unknown>>): void {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as {
    routes: { aiCapabilityOperations: string[]; aiNonRouteCapabilityTools: string[] };
  };
  assert.deepEqual(
    [...baseline.routes.aiNonRouteCapabilityTools].sort(),
    extensions.map((entry) => String((entry.ai as { tool?: string }).tool ?? '')).sort(),
  );
}

test('MIN-2-N1：非路由声明扩展恰为锁定清单、与常量深度相等、通过同一规则校验、进结构基线', () => {
  const doc = loadJson(OPENAPI_PATH) as OpenApiDoc & {
    'x-ai-non-route-capabilities'?: Array<Record<string, unknown>>;
  };
  const extensions = doc['x-ai-non-route-capabilities'] ?? [];
  assertNonRouteExtensions(extensions);
  assertNonRouteRulePasses(extensions, doc);
  assertNonRouteBaseline(extensions);
});

test('MIN-2：每条声明与 schemas 常量深度相等、tool 唯一、方法与风险一致', () => {
  const doc = loadJson(OPENAPI_PATH);
  const expected = expectedCapabilityEntries();
  const seenTools = new Set<string>();
  for (const [key, operation] of actualCapabilityEntries(doc)) {
    const tool = expected.get(key);
    assert.ok(tool, `操作 ${key} 必须对应锁定清单中的工具身份`);
    const ai = operation['x-ai'] as Record<string, unknown>;
    assert.ok(!seenTools.has(String(ai.tool)), `tool「${String(ai.tool)}」重复`);
    seenTools.add(String(ai.tool));
    assert.deepEqual(ai, expectedDeclaration(tool), `${key} 声明必须与常量深度相等`);
    if (isWriteTool(tool)) {
      assert.notEqual(WRITE_TOOL_OPERATIONS[tool].method, 'GET', '写能力不得为 GET');
      if (WRITE_TOOL_OPERATIONS[tool].risk === 'delete') {
        assert.equal(WRITE_TOOL_OPERATIONS[tool].method, 'DELETE', '删除类只对应 DELETE');
      }
    } else {
      assert.equal(ai.risk, 'read', `${key} 只读能力 risk 必须为 read`);
      assert.equal(operation ? key.split(' ')[0] : '', 'GET');
    }
  }
  assert.equal(seenTools.size, expected.size);
});

function assertPayloadCarrier(payloadSchema: SchemaNode): void {
  // 顶层：白名单与 maxProperties=10 保留；id 兼容订阅字符串 ID（sub_…）与数值 ID。
  assert.equal(payloadSchema.maxProperties, 10);
  assert.deepEqual(Object.keys(payloadSchema.properties ?? {}).sort(), [
    'accessId',
    'agentId',
    'aggregateId',
    'body',
    'enabled',
    'expectedRevision',
    'id',
    'resourceId',
    'versionNo',
  ]);
  assert.deepEqual([...(payloadSchema.properties?.id?.type as string[])].sort(), [
    'integer',
    'string',
  ]);
  assert.ok(
    isRecordValue(payloadSchema.additionalProperties),
    'payload 顶层附加键值须为 RECORD 值层',
  );
  assert.ok(
    isNestedValue(payloadSchema.properties?.body?.additionalProperties) ||
      isRecordValue(payloadSchema.properties?.body?.additionalProperties),
    'body 值须允许嵌套对象/数组',
  );
}

function assertWriteArgsWithinCarrier(payloadSchema: SchemaNode): void {
  const whitelist = new Set(Object.keys(payloadSchema.properties ?? {}));
  const MAX_PROPERTIES = payloadSchema.maxProperties ?? 0;
  for (const [tool, schema] of Object.entries(WRITE_TOOL_INPUT_SCHEMAS)) {
    const properties = (schema.properties ?? {}) as Record<string, SchemaNode>;
    const keys = Object.keys(properties);
    for (const key of keys) {
      assert.ok(
        whitelist.has(key),
        `${tool} 参数键 ${key} 不在提案响应白名单内——请同步契约 PROPOSAL_RECORD_JSON`,
      );
    }
    assert.ok(
      keys.length <= MAX_PROPERTIES,
      `${tool} 参数键数 ${keys.length} 超过契约 maxProperties=${MAX_PROPERTIES}`,
    );
    for (const [key, property] of Object.entries(properties)) {
      if (key === 'body') {
        // Phase 2 批 1（T8-02 登记）：body 值层与顶层附加键同形（RECORD_VALUE）——
        // 「值为标量数组的对象」（触发器 delivery.channelIds / dedupe）静态深度 3 为合法；
        // 再向下一层（对象内对象 / 对象内数组）仍不可表达，由下面的二级断言锁定。
        assert.ok(
          valueDepth(property) <= 3,
          `${tool}.body 嵌套深度 ${valueDepth(property)} 超过契约嵌套值层（≤3）`,
        );
        assertBodyFieldDepth(tool, property);
      } else {
        assert.equal(valueDepth(property), 0, `${tool}.${key} 应为标量参数`);
      }
    }
  }
}

function assertDiffCarrier(diffSchema: SchemaNode): void {
  // 测试返工 B-1：diff 三字段（before/after/willCreate/willDelete）值层与 payload.body
  // 同形扩展（RECORD_VALUE，触发器 delivery 嵌套数组需要）——payload 与 diff 不再逐字段
  // 深等，改为分别断言载体形状；`fields`（Phase 1 数组）由顶层附加键承载、不声明为对象。
  for (const diffField of ['before', 'after', 'willCreate', 'willDelete']) {
    const fieldSchema = diffSchema.properties?.[diffField] as SchemaNode | undefined;
    assert.ok(fieldSchema, `diff.${diffField} 必须声明`);
    assert.equal(fieldSchema.type, 'object', `diff.${diffField} 须为对象载体`);
    assert.ok(isRecordValue(fieldSchema.additionalProperties), `diff.${diffField} 值层须为 RECORD`);
    assert.equal(fieldSchema.maxProperties, 64, `diff.${diffField} 键上限 64`);
  }
  assert.ok(isRecordValue(diffSchema.additionalProperties), 'diff 顶层附加键值须为 RECORD 值层');
}

test('P1-2：提案响应 payload/diff 顶层白名单与上限不漂移，嵌套值结构锁定（写参数 ⊆ 白名单、≤ maxProperties）', () => {
  // 与 src/http/fastify/contracts/ai-workbench-proposals-contracts.ts 同步锁定。
  const response = AI_WORKBENCH_PROPOSAL_SCHEMAS.AiWorkbenchProposalResponse as SchemaNode;
  const view = response.properties?.data;
  const payloadSchema = view?.properties?.payload;
  const diffSchema = view?.properties?.diff;
  assert.ok(payloadSchema && diffSchema, '契约必须声明 payload/diff 记录载体');
  assertPayloadCarrier(payloadSchema);
  assertWriteArgsWithinCarrier(payloadSchema);
  assertDiffCarrier(diffSchema);
});

/** body 二级字段深度：嵌套值对象（如 delivery）内部子项必须标量或标量数组（契约边界）。 */
function assertBodyFieldDepth(tool: string, property: SchemaNode): void {
  void tool;
  const bodyProperties = (property.properties ?? {}) as Record<string, SchemaNode>;
  for (const [field, fieldSchema] of Object.entries(bodyProperties)) {
    if (valueDepth(fieldSchema) >= 2) {
      const nested = (fieldSchema.properties ?? {}) as Record<string, SchemaNode>;
      for (const [inner, innerSchema] of Object.entries(nested)) {
        if (innerSchema.type === 'object') {
          // N2（Phase 3 批 1）：definition 下最多一层子对象（display）；
          // 子对象内只能标量或标量数组，不得出现对象数组或三层以上嵌套。
          assert.equal(
            innerSchema.additionalProperties,
            false,
            `${tool}.body.${field}.${inner} 子对象必须封闭`,
          );
          const leaves = (innerSchema.properties ?? {}) as Record<string, SchemaNode>;
          for (const [leaf, leafSchema] of Object.entries(leaves)) {
            assert.ok(
              valueDepth(leafSchema) <= 1 && leafSchema.type !== 'object',
              `${tool}.body.${field}.${inner}.${leaf} 超过 N2 深度约束（值只能标量或标量数组）`,
            );
          }
          continue;
        }
        assert.ok(
          valueDepth(innerSchema) <= 1,
          `${tool}.body.${field}.${inner} 超过契约可表达深度（值只能标量或标量数组）`,
        );
      }
    } else {
      assert.ok(
        valueDepth(fieldSchema) <= 1,
        `${tool}.body.${field} 深度 ${valueDepth(fieldSchema)} 超过契约嵌套值层（≤1）`,
      );
    }
  }
}

test('MIN-2：结构基线 routes.aiCapabilityOperations 与能力集合排序后相等', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as {
    routes: { aiCapabilityOperations: string[]; aiNonRouteCapabilityTools: string[] };
  };
  const expected = [...expectedCapabilityEntries().keys()].sort();
  assert.deepEqual([...baseline.routes.aiCapabilityOperations].sort(), expected);
  // 批次 3 翻转（原意图：恰为触发器四件；新断言：五件 + list_triggers 只读特例；
  // 内容断言在 MIN-2-N1 用例）。
  assert.deepEqual(
    [...baseline.routes.aiNonRouteCapabilityTools].sort(),
    [...expectedNonRouteWriteTools(), ...READONLY_LIST_TOOL_NAMES].sort(),
    '结构基线非路由工具与常量派生一致（非路由写工具 + 只读特例集合）',
  );
});

test('MIN-2：ai-workbench 前缀除精确例外清单（知识检索 + 7 取证）外全部 x-ai === false 且理由充足（A8-b 防漂移）', () => {
  const doc = loadJson(OPENAPI_PATH);
  let checked = 0;
  for (const [routePath, item] of Object.entries(doc.paths ?? {})) {
    if (!routePath.startsWith('/api/v1/ai-workbench')) continue;
    for (const [method, operation] of Object.entries(item ?? {})) {
      const exception = AI_WORKBENCH_CAPABILITY_EXCEPTIONS.find(
        (entry) => entry.path === routePath && entry.method.toLowerCase() === method.toLowerCase(),
      );
      if (exception) {
        // 逐条精确例外（见 rules 例外常量）：只见 GET + read 且 tool 与常量一致。
        const ai = operation?.['x-ai'] as Record<string, unknown> | undefined;
        assert.equal(exception.method, 'GET', '例外仅允许 GET');
        assert.equal(ai?.tool, exception.tool);
        assert.equal(ai?.risk, 'read');
        checked += 1;
        continue;
      }
      assert.equal(
        operation?.['x-ai'],
        false,
        `${method.toUpperCase()} ${routePath} 不得声明能力（A8-b）`,
      );
      assert.ok(
        String(operation?.['x-ai-reason'] ?? '').length >= 8,
        `${method.toUpperCase()} ${routePath} 的不暴露理由过短`,
      );
      checked += 1;
    }
  }
  assert.ok(checked >= 1, 'ai-workbench 前缀至少有一条真实操作');
});

/** 路由承载部分（只读 + source==='route' 写声明）参与「与 HEAD 零变化」比对。 */
function routedOperationsForHeadCompare(): Array<{ method: string; path: string }> {
  return [
    ...Object.values(TOOL_OPERATIONS).filter((operation) => operation.path.startsWith('/')),
    ...Object.values(WRITE_TOOL_OPERATIONS).filter((operation) => operation.source === 'route'),
  ].map((operation) => ({ method: operation.method, path: operation.path }));
}

/** 单个操作的剥离比对：契约形状零变化 + 声明（x-ai）与 HEAD 逐字段相等（防声明漂移）。 */
function assertOperationUnchanged(
  current: OpenApiDoc,
  headDoc: OpenApiDoc,
  method: string,
  routePath: string,
): void {
  const headOperation = headDoc.paths?.[routePath]?.[method.toLowerCase()];
  assert.ok(headOperation, `HEAD 缺少 ${method} ${routePath}`);
  const currentOperation = current.paths?.[routePath]?.[method.toLowerCase()] ?? {};
  // 2026-12-26 幂等化：剥离声明后契约形状零变化，且声明本身与 HEAD 相等（对任意 HEAD 均成立）。
  assert.deepEqual(
    stripAiDeclaration(currentOperation),
    stripAiDeclaration(headOperation),
    `${method} ${routePath} 剥离声明后必须与 HEAD 逐字段相等（请求/响应契约零变化）`,
  );
  assert.deepEqual(
    headOperation['x-ai'] ?? null,
    currentOperation['x-ai'] ?? null,
    `${method} ${routePath} 的 x-ai 声明与 HEAD 必须相等（防声明漂移）`,
  );
}

/** 跳过「基线本就不存在 / 已登记合法变化」的路径（各自批次的例外注记见行内）。 */
function isHeadCompareException(method: string, routePath: string): boolean {
  if (routePath === NEW_SUMMARY_PATH) return true;
  // 批次 3 + Phase 3 批 2：工作台前缀精确例外（知识检索 + 7 取证）为本批新增路径，不参与零变化比对。
  if (
    AI_WORKBENCH_CAPABILITY_EXCEPTIONS.some(
      (entry) => entry.path === routePath && entry.method.toLowerCase() === method.toLowerCase(),
    )
  ) {
    return true;
  }
  // 批次 6（01 §4.1 #1）：rules-audit 为新增源端点，不参与零变化比对。
  if (routePath === '/api/v1/resources/rules-audit') return true;
  // 批次 4 报表扩 workbench 维度：响应契约相对 HEAD 合法变化，声明（x-ai）仍不变。
  if (routePath === '/api/v1/ai/usage') return true;
  return false;
}

test('MIN-2：15 个存量操作剥离声明后与 git HEAD 同名操作逐字段相等（契约形状零变化，声明与 HEAD 相等）', () => {
  const current = loadJson(OPENAPI_PATH);
  const head = spawnSync('git', ['show', 'HEAD:contracts/openapi.json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(head.status, 0, `git show HEAD:contracts/openapi.json 失败：${head.stderr}`);
  const headDoc = JSON.parse(head.stdout) as OpenApiDoc;
  for (const { method, path: toolPath } of routedOperationsForHeadCompare()) {
    const routePath = toOpenApiPath(toolPath);
    if (isHeadCompareException(method, routePath)) continue;
    assertOperationUnchanged(current, headDoc, method, routePath);
  }
});

test('新增只读接口：鉴权、no-store、入参校验与响应形状', async (t) => {
  const { app, db, dir } = await createB3aApp();
  t.after(async () => closeB3a({ app, db, dir }));
  const url = '/api/v1/logs/access/summary';

  const anonymous = await app.inject({ method: 'GET', url });
  assert.equal(anonymous.statusCode, 401, '未登录 401');

  // 落一条错误访问日志：汇总应含该行，且与工具的单一实现逐字段一致。
  db.prepare(
    `INSERT INTO access_logs (created_at, kind, target_type, method, path, status)
     VALUES (?, 'ai', 'ai', 'POST', '/api/v1/ai/chat/completions', 502)`,
  ).run(new Date().toISOString());

  const { cookie } = await setupAdmin(app);
  const admin = await app.inject({ method: 'GET', url, headers: { cookie } });
  assert.equal(admin.statusCode, 200, '管理员会话 200');
  assert.match(String(admin.headers['cache-control'] || ''), /no-store/);
  const body = JSON.parse(admin.payload) as Record<string, unknown>;
  const direct = summarizeAccessLogs(db, {}, Date.now());
  assert.deepEqual(
    Object.keys(body).sort(),
    [
      'buckets',
      'byKind',
      'byRoute',
      'byStatusClass',
      'errorFirstAt',
      'errors',
      'range',
      'total',
      'truncated',
    ],
    '响应字段严格对应 summarizeAccessLogs 的返回形状',
  );
  assert.equal(body.total, 1, '汇总计入种子行');
  assert.equal(body.errors, 1);
  assert.ok(
    (body.byRoute as Array<Record<string, unknown>>).some((row) => row.lastErrorAt !== null),
    '路由形状行带错误时间',
  );
  // 单一实现：接口响应与直接调用 summarizeAccessLogs 的结构一致（时间字段取整前一致）。
  assert.equal((body.byKind as Array<Record<string, unknown>>)[0].kind, direct.byKind[0]?.kind);

  const ranged = await app.inject({ method: 'GET', url: `${url}?range=1h`, headers: { cookie } });
  assert.equal(ranged.statusCode, 200);
  assert.equal((JSON.parse(ranged.payload) as { range: { label: string } }).range.label, '1h');

  const invalid = await app.inject({
    method: 'GET',
    url: `${url}?range=bogus`,
    headers: { cookie },
  });
  assert.equal(invalid.statusCode, 422, '未知 range 参数 422（查询串不透传）');
  const unknownParam = await app.inject({ method: 'GET', url: `${url}?q=x`, headers: { cookie } });
  assert.equal(unknownParam.statusCode, 422, '未知查询参数拒绝');
});

/** 规则审计夹具行（含 payload/重复/冲突/格式问题；slug 与来源地址不应出现在出参）。 */
function seedRulesAuditRows(db: {
  prepare(sql: string): { run(...args: unknown[]): unknown };
}): void {
  db.prepare(
    `INSERT INTO resources
       (id, slug, name, kind, rule_type, content, enabled, revision, created_at, updated_at,
        description, source_url)
     VALUES (91, 'audit-slug-91', '审计规则集', 'rules', 'proxy',
        '# 注释\nDOMAIN-SUFFIX,payload-example.com,DIRECT\n\nDOMAIN-SUFFIX,payload-example.com,DIRECT\nDOMAIN,conflict-example.org,PROXY\nDOMAIN,conflict-example.org,DIRECT\nBAD-LINE-NO-COMMA\nDOMAIN-KEYWORD,kw-example,DIRECT',
        1, 3, ?, ?, '规则审计夹具', 'https://source.example.com/rules.list')`,
  ).run(new Date().toISOString(), new Date().toISOString());
  db.prepare(
    `INSERT INTO resources (id, slug, name, kind, rule_type, content, enabled, revision,
       created_at, updated_at)
     VALUES (92, 'toc-slug-92', '目录规则', 'rules', 'toc', '# x', 1, 1, ?, ?)`,
  ).run(new Date().toISOString(), new Date().toISOString());
}

/** 审计成功响应的形状与脱敏断言（批次 6 analyze_mihomo_rules）。 */
function assertRulesAuditPayload(data: Record<string, unknown>): void {
  assert.deepEqual(
    Object.keys(data).sort(),
    [
      'conflicts',
      'duplicates',
      'found',
      'malformedLines',
      'policyCounts',
      'reason',
      'resource',
      'stats',
      'typeCounts',
    ],
    '响应字段与契约白名单逐键相等',
  );
  assert.equal(data.found, true);
  const resource = data.resource as Record<string, unknown>;
  assert.deepEqual(
    Object.keys(resource).sort(),
    ['enabled', 'id', 'kind', 'name', 'revision', 'ruleType', 'updatedAt'],
    '资源块不含 slug/来源地址',
  );
  const stats = data.stats as Record<string, number>;
  assert.equal(stats.entries, 5);
  assert.equal(stats.duplicateLines, 1);
  assert.equal(stats.conflictCount, 1);
  assert.equal(stats.malformedCount, 1);
  const serialized = JSON.stringify(data);
  assert.equal(serialized.includes('payload-example.com'), false, '不含规则 payload');
  assert.equal(serialized.includes('conflict-example.org'), false, '不含冲突行 payload');
  assert.equal(serialized.includes('audit-slug-91'), false, '不含 slug（公开路径）');
  assert.equal(serialized.includes('source.example.com'), false, '不含来源地址');
  assert.equal(serialized.includes('BAD-LINE-NO-COMMA'), false, '不含格式问题行原文');
  assert.equal(
    (data.duplicates as Array<Record<string, unknown>>).length,
    1,
    '重复组只留类型/策略/行号',
  );
}

/** found=false 语义断言：不带资源字段与统计。 */
function assertRulesAuditMiss(data: Record<string, unknown>, resourceId: number, reason: string) {
  assert.equal(data.found, false, `资源 ${resourceId} 不进入审计`);
  assert.equal(data.reason, reason);
  assert.equal(data.resource, null, `资源 ${resourceId} 不回资源字段`);
  assert.equal(data.stats, null, `资源 ${resourceId} 不回统计`);
}

test('批次6 analyze_mihomo_rules：新只读接口鉴权、no-store、入参校验与脱敏响应', async (t) => {
  const { app, db, dir } = await createB3aApp();
  t.after(async () => closeB3a({ app, db, dir }));
  const url = '/api/v1/resources/rules-audit';
  const get = (query: string, cookie: string) =>
    app.inject({ method: 'GET', url: `${url}${query}`, headers: { cookie } });

  const anonymous = await app.inject({ method: 'GET', url });
  assert.equal(anonymous.statusCode, 401, '未登录 401');

  seedRulesAuditRows(db);
  const { cookie } = await setupAdmin(app);
  const admin = await get('?resourceId=91', cookie);
  assert.equal(admin.statusCode, 200, '管理员会话 200');
  assert.match(String(admin.headers['cache-control'] || ''), /no-store/);
  assertRulesAuditPayload((JSON.parse(admin.payload) as { data: Record<string, unknown> }).data);

  // 非 proxy 规则 / 不存在：found=false 且不带资源字段。
  for (const [resourceId, reason] of [
    [92, 'not_proxy_rules'],
    [999999, 'resource_not_found'],
  ] as Array<[number, string]>) {
    const miss = await get(`?resourceId=${resourceId}`, cookie);
    assert.equal(miss.statusCode, 200);
    assertRulesAuditMiss(
      (JSON.parse(miss.payload) as { data: Record<string, unknown> }).data,
      resourceId,
      reason,
    );
  }

  // 入参：缺 resourceId、非整数、多余键（q 不在能力入参）、越界值一律 422。
  for (const query of ['', '?resourceId=abc', '?resourceId=91&q=x', '?resourceId=0']) {
    const invalid = await get(query, cookie);
    assert.equal(invalid.statusCode, 422, `非法入参 ${query || '（空）'} 拒绝`);
  }
});

/**
 * MAJ-2（T1-07）：声明 schema_hash 冻结表——tool → capabilitySchemaHash
 * （五项声明派生字段 tool/description/risk/elevated/inputSchema 键排序 SHA-256）。
 * Phase 3 批 1（R17）：由 33 条路由承载能力扩为 **39 条**（33 路由 + 6 存量非路由：
 * 触发器五件 + list_triggers）；新增产出五件由 MIN-2-N1 常量深度相等另行锁定。
 * 任何一条变化即红（生产后果：重启后既有能力成批逾期 fail-closed），须评审后有意更新。
 * HEAD 比对例外名单中的 3 条能力声明（access-summary / knowledge-search / rules-audit）
 * 同被本表覆盖；第 4 条例外路径 /api/v1/ai/usage 不是能力声明（x-ai=false），无哈希对象。
 */

/** 路由承载的 14 条写/删除工具键（按 source 过滤派生，不写死）。 */
const WRITE_TOOL_OPERATIONS_KEYS = Object.freeze(
  (Object.entries(WRITE_TOOL_OPERATIONS) as Array<[WriteToolName, { source: string }]>)
    .filter(([, operation]) => operation.source === 'route')
    .map(([tool]) => tool),
);

const FROZEN_ROUTE_DECLARATION_HASHES: Record<string, string> = Object.freeze({
  adopt_output_draft: 'f92277266d5f53346133fc1c59eb02c1c109143c7579d36a3f946ed74a5b5a49',
  analyze_ai_usage: 'cb4c21324960e05aee23bb61092c82f300d5e032a0f1a0772c50a763bea723ad',
  analyze_config_impact: '61e9df26e9cbaead0fe68733a21cb8cf516af1e7b63df4279782c891e9984a7b',
  analyze_mihomo_rules: 'e134f11ed41a179541a3140f38dc8d0c16010690235251568b5d8103c43111fd',
  create_digest_trigger: 'b51c91378fcea596de5cd8b6bc348e15209f5bf269016bf5d2949aa5dc50a34d',
  create_maintenance_window: '1086b487438438756defe01f4864617e783bf77aab9ecd014f9f86772f600b18',
  create_monitor: '8b4d0a9e2723eb82c6e508f3e85065793b20b19ae2e57ebe5c92e51d1d708dff',
  create_resource: 'c594eccbbcef1de8e4230fdfe7b07b68794114073e3f49a2b9daed6c0a635f5b',
  create_status_event: '617780528bcdb48f0f5c57cc4c29ad0a7fea35f8473c3f69b29efda853ecd7c6',
  create_trigger: '535497edcbb0a043209c1a15cc8aa53c13ce04059f6c47018ae72e9afc068262',
  delete_aggregate: 'a8b14148bbb866fe2c51c30481ce46eec52aa12a0ea46a232541170e41af559c',
  delete_resource: '26689e2c2851efe4050215e2a94d6e446318064982e22ce2f709c9f3e493e010',
  delete_subscription: 'fd9a781c52a50a86ca483e9731463954f962e99472d59eb812fc4c4fa73d70ca',
  delete_trigger: 'a76a8443946d1f50d6c71ecb75ee73212deb658f8e8167499a4cbe056761f364',
  detect_ai_spend_anomaly: '8c61ab0c88320dfb159cb610d04126844e4b2a67512c9285f0e0e91507168c51',
  diagnose_issue: '37d29f11644c75c853ed2e3fe746069cc5a44ff493504c45fdc668631b313e1f',
  diff_config_version: '7123491f841b60017d932da5f4ef72b731623c2d32f0d0e80c8f06b55e62f933',
  drill_ai_failover: '809a6c50eafc3f48c6cefe381ff5f2e365cb7cb04b28592bce2571525d3a9bff',
  drill_notification_retry: 'c73af9ceed38a93d085855fbe3d20072abff6c2f8b5b74bf40361e64bc947378',
  drill_subscription_fallback: '60ffa45cd05026990c7944064dc5ddc9784587a56d6a24c48fbced29233840ff',
  get_access_attribution: '8078cff0dc8be3fbf393077b6b5bafdf5e43670c3fbe117ddbbbcb9fc68f7a4a',
  get_access_errors: '3b540ea6aa2603773f0b8d08cdfd757954b4a2c5eecbd414e232d15d0d3a9de1',
  get_access_summary: '355b83619f595787a130a61fe68fdc46e595da365ade98b0c0e709d2cd8da0d8',
  get_aggregate: '9e5cf459dde4f9df0e67310ccc371682c7bce79cac3e3a0bea80fd71295d49e6',
  get_ai_budget_status: '9e5a6d10236fd6cb8a0cceaf596f05a88f996323417a1b41d5ecd4cc195bafe4',
  get_ai_failure_timeline: '9502b29542145192a328c523553cd5b066ae0ed0b0ffec56d6ed8df9037d25f0',
  get_ai_usage: '8f6aa65686e2ffccbded081a5e7f34f1067385c5031da771946e5de106c4a42d',
  get_config_changes: '0a4b5094c4928150bda79eb89381728a10add7e5427ce985e20f824d596e22c5',
  get_mcp_check_status: 'fb17cba25b7e67b2f63b1b2148f991697edf76ba2f3d161bd4740949ca39be8a',
  get_object_history: '51aaef5116a58c168ea4ff5054ed32a3bef867e9f6ef21a76e879ad70d33e730',
  get_resource: '736180d201a238c037d7a3865c9cd22cf74faf1503c6c9ba2769eb7a1e5fb8bb',
  get_status_event: 'd026413f596d16a24eb38f8ccb2269f5518daddfd21cd50007225f37a16961e4',
  get_subscription: '22b02d7bd210bc6114c9385ba970321dc3d8642ae8d8261d87a4344e51d4a72f',
  get_subscription_checks: '37b107f6c6f2a21e3e21c50566bc77517464a00b38789e14c47b0f431e4771a1',
  get_traffic_stats: '046267378a9f9306979f9b5b7635f7c47691f55db67e3a89300d288091227b72',
  list_aggregates: '2a5e4ef79e2643ee3a79e52ec60aff8d56dda5c17bc3059341bd530151d919dc',
  list_check_runs: 'bd941cd4c7a9fcdfd2304a8c56d8b69add64e7af1e76a037688ae9e9912967f1',
  list_hosts: '4a9a931562615a5a4bbe30166166186263659bee1efb47851e62e22c0347e531',
  list_maintenance_windows: 'bc14ec6bf8d3331a73bdbfa77f51a2cf625009cc610052c3b700087c29e8ce13',
  list_monitors: 'b6f5be690a9eb1e69855bbce4efb98c24fc17227bc697a52c7b6d350c97d6473',
  list_notification_channels: 'fee01c20c26c16d0146ede0fdfee5979b64bd7fc0b9284e380d2b80dd91fdd6e',
  list_resources: 'd78a1b77df06a9e7aa4b65c303b2184472ec882ad01822bcced8165f5d4ba6a8',
  list_status_events: 'dc52f39b85fc8f3749916fa806582a3c1038341f59523ff1a39af689dffa286d',
  list_subscriptions: '7df7f58fc3ef12e4eb26edbff81832bf63e0ffdbb52023a7874326a99904cd23',
  list_triggers: '8f9b44c12a6252b148fada4ae94fa666ef89ce12158764e107c2a9a48836d61a',
  merge_tvbox_sites: '5e22901ff2593d82590d114a5bd0dc3dc335ed6d18f51aaf9dbf4e0939935f10',
  propose_plan: '60346e1b166ce5caa3ee375324679107a0ee4e0619a20bc8a0e5d38a4a63a52f',
  query_audit_logs: '246e41c9f2dc5384fc8ca4356d59d73407b7a03064ddf437c48540e473b83230',
  remove_tvbox_sites: 'd6176a144f34071c75c379bfbae3e95db76fba5f93b99e7a66c151e5cc7cefb2',
  restore_aggregate_version: '2e43db656518605f57955c7e6363cedb64cd3cf111e595b247963482c63777ce',
  restore_resource_version: 'bb128ab750a2a15118d91fc76375c7ef81b0ecb6e79b1d91f9f56b75aeb7efc6',
  search_knowledge: 'f0385342c00ccedd45672dda3cad114414b3d6ed6ace79431aa02d5665e0db87',
  simulate_ai_gateway_client: 'b4c782a4623d52a044a8e8cc994b28de18fe2f9ea5cd6da694bc95136fee73ef',
  simulate_legado_client: 'da56155746215bf75397fad75624f712fa13729f1d6594e030a305714c258ff6',
  simulate_mcp_client: 'a5628a4588f14fc92242afb606f276d61fee1c48c8152b3f65a2fbad7a12c0ff',
  simulate_mihomo_client: '38014d5f35349185e5c69bdff1d6dff0a48eb23c4ef6650d947004a9ad6fde7c',
  simulate_tvbox_client: 'f03c38709fe7fbef748ca18cc1cc94a54cf3608fdb2a370d4d16b92dce617400',
  toggle_aggregate: 'f5638c8773d511eb6ca43bb38ef67f5398bb9ca982a90edc1516854102523513',
  toggle_aggregate_key: 'e45e519cd85529675f712860d25903d3bd359d02b3e3d6e55fc299bce4738ce5',
  toggle_monitor: 'e77655c025c64b71f9949052fc0f5b36a4c96618d427190a3213d8a380d7184e',
  toggle_subscription: 'b1d7e0a33316b57cc8734e814bbae7e77547d843edeccb4ddc79a4fcec91c86e',
  toggle_trigger: '6dcdaddde44dea02cbd36f323f8b4f2e29960fbf7e545ff545c562715f48182b',
  update_aggregate_budget: '65b26e89fc552fcc63798f4ebbc64a669cc602faa01583e3385f3d513f218baa',
  update_aggregate_key_limits: 'f1ef6ec6a446a31ff360453a7fa445f7954b5d055371892cbb41dd1230965f9d',
  update_aggregate_routing: '034105f3d584cbf8143c65cda1f290ff40666296f97bcf61452fb8d8b04dd5e7',
  update_monitor: 'a5d3a905646cacc48356cbf79d7173b93aab9bdf76954a334464714c403dd34d',
  update_resource: '0f9e386c9f19ad31f442aa0bbeae04488740e7682c2db0cb938efdeb047260af',
  update_role_budget: '198e8068838d416467992de69d37bd9317a7bbcc8272f2c49140cf1f48635b75',
  update_subscription: '39386099e60654451b29dbf7d1e4e80f3cb23452f57963e7c7d7ed5dd6c72a91',
  update_trigger: '6929807bfe75aec5edbe0ddacb2485e3dc5dd23ab90c91ae6c56b12e31897ae7',
  validate_resource: '6f9d636c8039982d44f9604f98a93f7b33cb8e3e5a29a3a91f8040b4afdd8949',
});

function addRouteDeclarationHashes(computed: Map<string, string>): void {
  for (const tool of Object.keys(TOOL_OPERATIONS)) {
    // 批次 3 翻转：list_triggers 为非路由只读特例，不计入路由承载能力（仍 33 条）。
    if (!TOOL_OPERATIONS[tool as keyof typeof TOOL_OPERATIONS].path.startsWith('/')) continue;
    computed.set(
      tool,
      capabilitySchemaHash({
        tool,
        description: TOOL_DESCRIPTIONS[tool as keyof typeof TOOL_DESCRIPTIONS],
        risk: 'read',
        inputSchema: TOOL_INPUT_SCHEMAS[tool as keyof typeof TOOL_INPUT_SCHEMAS],
      }),
    );
  }
  for (const writeTool of WRITE_TOOL_OPERATIONS_KEYS) {
    const operation = WRITE_TOOL_OPERATIONS[writeTool];
    if (operation.source !== 'route') continue;
    computed.set(
      writeTool,
      capabilitySchemaHash({
        tool: writeTool,
        description: WRITE_TOOL_DESCRIPTIONS[writeTool],
        risk: operation.risk,
        ...(operation.risk === 'write' && operation.elevated ? { elevated: true } : {}),
        inputSchema: WRITE_TOOL_INPUT_SCHEMAS[writeTool],
      }),
    );
  }
}

function addLegacyNonRouteHashes(computed: Map<string, string>): void {
  // 存量非路由 6 条（触发器五件 + list_triggers）+ Phase 4 批 1 回滚两件纳入同一冻结表；
  // m2：哈希直接取生产 nonRouteDeclaredCapabilities() 派生结果，不再测试侧自拼。
  const legacyTools = new Set<string>([
    ...TRIGGER_WRITE_TOOL_NAMES,
    'list_triggers',
    ...CONFIG_WRITE_TOOL_NAMES,
    ...BUDGET_WRITE_TOOL_NAMES,
    ...TVBOX_WRITE_TOOL_NAMES,
    ...ADOPT_DRAFT_TOOL_NAMES,
    ...PLAN_WRITE_TOOL_NAMES,
  ]);
  for (const row of nonRouteDeclaredCapabilities()) {
    if (legacyTools.has(row.toolName)) computed.set(row.toolName, row.schemaHash);
  }
}

test('MAJ-2/T1-07：71 条声明 schema_hash 冻结表逐条相等（55 路由 + 16 非路由；漂移即红）', () => {
  const computed = new Map<string, string>();
  addRouteDeclarationHashes(computed);
  assert.equal(computed.size, 55, '路由承载能力恰 55 条（41 只读 + 14 路由写/删除）');
  addLegacyNonRouteHashes(computed);
  assert.equal(computed.size, 71, '存量声明恰 71 条（55 路由 + 16 非路由）');
  assert.deepEqual(
    Object.keys(FROZEN_ROUTE_DECLARATION_HASHES).sort(),
    [...computed.keys()].sort(),
    '冻结表键集合与存量能力集合一致',
  );
  for (const [tool, frozen] of Object.entries(FROZEN_ROUTE_DECLARATION_HASHES)) {
    assert.equal(computed.get(tool), frozen, `${tool} 的声明哈希漂移——须评审后有意更新冻结表`);
  }
});

function elevatedToolMeta(tool: string): {
  identity: { operationId: string; method: string; path: string; risk: 'write' | 'delete' };
  description: string;
  schema: Record<string, unknown>;
} {
  const row = nonRouteDeclaredCapabilities().find((item) => item.toolName === tool);
  assert.ok(row, `${tool} 非路由声明存在`);
  return {
    identity: {
      operationId: row.operationId,
      method: row.method,
      path: row.path,
      risk: row.risk === 'delete' ? 'delete' : 'write',
    },
    description: row.description,
    schema: JSON.parse(row.inputSchemaJson) as Record<string, unknown>,
  };
}

test('R12 回归：预置不含 elevated 旧哈希行 → 同步后触发器四写件与产出三写件 stale=1，覆盖列不变', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-decl-stale-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const legacy = nonRouteDeclaredCapabilities().filter((row) => row.elevated);
  assert.equal(
    legacy.length,
    16,
    '含 elevated 的非路由写件恰 16 条（触发器四 + 产出三 + 回滚两件 + 预算四件 + 批 6 三件）',
  );
  const insert = db.prepare(
    `INSERT INTO ai_workbench_capabilities
       (tool_name, operation_id, method, path, description, input_schema, risk, elevated,
        enabled, description_override, role_visibility, source, schema_hash, stale,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, NULL, '["通用助手"]', 'tool', ?, 0, 1, 1)`,
  );
  for (const row of legacy) {
    const meta = elevatedToolMeta(row.toolName);
    const oldHash = capabilitySchemaHash({
      tool: row.toolName,
      description: meta.description,
      risk: meta.identity.risk,
      inputSchema: meta.schema,
    });
    insert.run(
      row.toolName,
      meta.identity.operationId,
      meta.identity.method,
      meta.identity.path,
      meta.description,
      JSON.stringify(meta.schema),
      meta.identity.risk,
      oldHash,
    );
  }
  const result = syncCapabilityRegistry(db, nonRouteDeclaredCapabilities(), 1000);
  assertR12AfterSync(db, legacy, result);
});

function assertR12AfterSync(
  db: PlatformDatabase,
  legacy: ReturnType<typeof nonRouteDeclaredCapabilities>,
  result: ReturnType<typeof syncCapabilityRegistry>,
): void {
  assert.equal(result.updated, 16, '16 条旧哈希行更新');
  assert.equal(result.inserted, 5, '其余 5 条非路由声明首次落库');
  assert.equal(result.staled, 0);
  const staleRows = db
    .prepare(
      "SELECT tool_name, stale, enabled, role_visibility, elevated FROM ai_workbench_capabilities WHERE source = 'tool' ORDER BY tool_name",
    )
    .all() as Array<Record<string, unknown>>;
  const byName = new Map(staleRows.map((row) => [String(row.tool_name), row]));
  for (const row of legacy) {
    const after = byName.get(row.toolName);
    assert.equal(after?.stale, 1, `${row.toolName} stale=1`);
    assert.equal(after?.enabled, 1, `${row.toolName} enabled 覆盖列保留`);
    assert.equal(after?.role_visibility, '["通用助手"]', `${row.toolName} role_visibility 保留`);
    assert.equal(after?.elevated, 1, `${row.toolName} elevated 派生更新`);
  }
  for (const tool of [
    'delete_trigger',
    'list_triggers',
    'list_outputs',
    'delete_output',
    'remove_tvbox_sites',
  ]) {
    assert.equal(byName.get(tool)?.stale, 0, `${tool} 不受影响`);
  }
  assert.equal(byName.size, 21);
  assert.equal(OUTPUT_WRITE_TOOL_NAMES.length, 4);
}

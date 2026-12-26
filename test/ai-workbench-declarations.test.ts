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

/** 工具 → `METHOD {path}`（OpenAPI 路径形状）：16 只读 + 1 知识检索 + 14 写 / 删除（批次 3）。 */
function expectedCapabilityEntries(): Map<string, ToolName | WriteToolName> {
  const entries = new Map<string, ToolName | WriteToolName>();
  for (const [tool, operation] of Object.entries(TOOL_OPERATIONS)) {
    entries.set(`${operation.method} ${toOpenApiPath(operation.path)}`, tool as ToolName);
  }
  for (const [tool, operation] of Object.entries(WRITE_TOOL_OPERATIONS)) {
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

test('MIN-2：openapi 能力声明集合恰为锁定清单（16 只读 + 1 知识检索 + 14 写/删除，多一少一即红）', () => {
  const doc = loadJson(OPENAPI_PATH);
  const expected = [...expectedCapabilityEntries().keys()].sort();
  const actual = [...actualCapabilityEntries(doc).keys()].sort();
  assert.deepEqual(actual, expected);
  const summary = doc.paths?.[NEW_SUMMARY_PATH]?.get;
  assert.ok(summary, '本批新建的访问日志汇总只读接口必须存在于契约');
  assert.equal(summary.operationId, 'accessLogSummary');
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

test('P1-2：提案响应 payload/diff 顶层白名单与上限不漂移，嵌套值结构锁定（写参数 ⊆ 白名单、≤ maxProperties）', () => {
  // 与 src/http/fastify/contracts/ai-workbench-proposals-contracts.ts 的 PROPOSAL_RECORD_JSON 同步锁定
  const response = AI_WORKBENCH_PROPOSAL_SCHEMAS.AiWorkbenchProposalResponse as SchemaNode;
  const view = response.properties?.data;
  const payloadSchema = view?.properties?.payload;
  const diffSchema = view?.properties?.diff;
  assert.ok(payloadSchema && diffSchema, '契约必须声明 payload/diff 记录载体');
  // 顶层：白名单与 maxProperties=8 保留；id 兼容订阅字符串 ID（sub_…）与数值 ID。
  assert.equal(payloadSchema.maxProperties, 8);
  assert.deepEqual(Object.keys(payloadSchema.properties ?? {}).sort(), [
    'body',
    'enabled',
    'expectedRevision',
    'id',
  ]);
  assert.deepEqual([...(payloadSchema.properties?.id?.type as string[])].sort(), [
    'integer',
    'string',
  ]);
  // 嵌套：顶层附加键（before/after/willCreate/budget/fields）与 body 值允许对象/数组嵌套到嵌套值层。
  assert.ok(isRecordValue(payloadSchema.additionalProperties), '顶层附加键值须允许嵌套对象/数组');
  assert.ok(
    isNestedValue(payloadSchema.properties?.body?.additionalProperties),
    'body 值须允许嵌套对象/数组',
  );
  assert.deepEqual(diffSchema, payloadSchema, 'payload 与 diff 共用同一记录载体形状');
  // 写参数键不漂移：键 ⊆ 白名单、单工具 ≤ maxProperties、嵌套深度不超过契约嵌套值层（body ≤ 2）。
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
        assert.ok(
          valueDepth(property) <= 2,
          `${tool}.body 嵌套深度 ${valueDepth(property)} 超过契约嵌套值层（≤2）`,
        );
      } else {
        assert.equal(valueDepth(property), 0, `${tool}.${key} 应为标量参数`);
      }
    }
  }
});

test('MIN-2：结构基线 routes.aiCapabilityOperations 与能力集合排序后相等', () => {
  const baseline = JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as {
    routes: { aiCapabilityOperations: string[] };
  };
  const expected = [...expectedCapabilityEntries().keys()].sort();
  assert.deepEqual([...baseline.routes.aiCapabilityOperations].sort(), expected);
});

test('MIN-2：ai-workbench 前缀除知识检索例外外全部 x-ai === false 且理由充足（A8-b 防漂移）', () => {
  const doc = loadJson(OPENAPI_PATH);
  let checked = 0;
  for (const [routePath, item] of Object.entries(doc.paths ?? {})) {
    if (!routePath.startsWith('/api/v1/ai-workbench')) continue;
    for (const [method, operation] of Object.entries(item ?? {})) {
      if (routePath === '/api/v1/ai-workbench/knowledge/search' && method === 'get') {
        // 批次 3 助理裁决 2：唯一挂工作台前缀的只读能力例外（逐条精确匹配，见 rules 例外常量）。
        const ai = operation?.['x-ai'] as Record<string, unknown> | undefined;
        assert.equal(ai?.tool, 'search_knowledge');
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

test('MIN-2：15 个存量操作剥离声明后与 git HEAD 同名操作逐字段相等（契约形状零变化，声明与 HEAD 相等）', () => {
  const current = loadJson(OPENAPI_PATH);
  const head = spawnSync('git', ['show', 'HEAD:contracts/openapi.json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(head.status, 0, `git show HEAD:contracts/openapi.json 失败：${head.stderr}`);
  const headDoc = JSON.parse(head.stdout) as OpenApiDoc;
  const existingOps = [...Object.values(TOOL_OPERATIONS), ...Object.values(WRITE_TOOL_OPERATIONS)];
  for (const operation of existingOps) {
    const routePath = toOpenApiPath(operation.path);
    if (routePath === NEW_SUMMARY_PATH) continue;
    if (routePath === '/api/v1/ai-workbench/knowledge/search') continue;
    // 批次 6（01 §4.1 #1）：rules-audit 为新增源端点，HEAD（4.34.0）不存在；
    // 与 knowledge/search 同为「新增操作」例外，不参与「零变化」比对。
    if (routePath === '/api/v1/resources/rules-audit') continue;
    // 批次 4 报表扩 workbench 维度（01 §8-4，不兼容变更已登记）：AiUsageQuery/
    // AiUsageResponse 形状 union 化（cost 可空、workbench 行只含角色与数值），
    // 响应契约相对 HEAD 合法变化，不参与「零变化」比对；声明（x-ai）仍不变。
    if (routePath === '/api/v1/ai/usage') continue;
    const method = operation.method.toLowerCase();
    const headOperation = headDoc.paths?.[routePath]?.[method];
    assert.ok(headOperation, `HEAD 缺少 ${operation.method} ${routePath}`);
    const currentOperation = current.paths?.[routePath]?.[method] ?? {};
    // 2026-12-26 幂等化：原断言「HEAD 不应已有声明」是一次性断言——本批合入后 HEAD
    // 即含声明，测试在 commit 后永久失败（公开 CI 于 4.35.0 快照首次暴露，私有 HEAD
    // 本地复跑同样失败）。改为双向锁定：剥离声明后契约形状零变化，且声明（x-ai）
    // 本身与 HEAD 逐字段相等（防声明漂移），对任意 HEAD 均成立。
    assert.deepEqual(
      stripAiDeclaration(currentOperation),
      stripAiDeclaration(headOperation),
      `${operation.method} ${routePath} 剥离声明后必须与 HEAD 逐字段相等（请求/响应契约零变化）`,
    );
    assert.deepEqual(
      headOperation['x-ai'] ?? null,
      currentOperation['x-ai'] ?? null,
      `${operation.method} ${routePath} 的 x-ai 声明与 HEAD 必须相等（防声明漂移）`,
    );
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

/*
 * AI 预算管家安全与资产锁测试（Phase 4 批 4）：
 * AC-01 能力/例外/PAT/契约；AC-02 静态阈值与入参封闭；AC-15 恢复说明静态；
 * AC-18 三层词表逐键、信封十三例与凭据失败关闭、扫描器零 diff；
 * AC-19 只读 SQL 白名单、库表前后快照、零出站/解密/模型/通知；
 * AC-22 文档/计数/基线锁；AC-23 HTTP 矩阵与同源；AC-25 不兼容；AC-26 前端范围。
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { runBudgetRead } from '../src/modules/ai-workbench/budget/tools.js';
import {
  ANALYZE_AI_USAGE_TEMPLATE,
  DETECT_AI_SPEND_ANOMALY_TEMPLATE,
  GET_AI_BUDGET_STATUS_TEMPLATE,
} from '../src/modules/ai-workbench/budget/templates.js';
import {
  BUDGET_ANOMALY_MESSAGES,
  BUDGET_ANOMALY_THRESHOLDS,
  BUDGET_ERROR_MESSAGES,
  BUDGET_RECOMMENDATION_CODES,
} from '../src/modules/ai-workbench/budget/copy.js';
import { BUDGET_READ_TOOL_NAMES } from '../src/modules/ai-workbench/budget/tool-names.js';
import {
  TOOL_DESCRIPTIONS,
  TOOL_INPUT_SCHEMAS,
  TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/schemas.js';
import {
  BUDGET_WRITE_TOOL_DESCRIPTIONS,
  BUDGET_WRITE_TOOL_INPUT_SCHEMAS,
  BUDGET_WRITE_TOOL_NAMES,
  BUDGET_WRITE_TOOL_OPERATIONS,
} from '../src/modules/ai-workbench/tools/budget-write-schemas.js';
import { nonRouteDeclaredCapabilities } from '../src/modules/ai-workbench/declaration-non-route.js';
import { AI_WORKBENCH_CAPABILITY_EXCEPTIONS } from '../src/modules/ai-workbench/declaration-rules.js';
import { syncCapabilityRegistry } from '../src/modules/ai-workbench/registry.js';
import { isCookieOnlyRoute } from '../src/modules/auth/pat/policy.js';
import { AI_WORKBENCH_BUDGET_ROUTES } from '../src/http/fastify/contracts/ai-workbench-budget-contracts.js';
import { AI_WORKBENCH_BUDGET_SCHEMAS } from '../src/http/fastify/contracts/ai-workbench-budget-schemas.js';
import { buildToolResultEnvelope } from '../src/modules/ai-workbench/runtime/prompts.js';
import { RESERVED_ENVELOPE_KEYS } from '../src/modules/ai-workbench/runtime/constants.js';
import { scanSensitive } from '../src/modules/ai-workbench/tools/projection.js';
import { forbiddenSchemaPropertyName } from '../src/modules/ai-workbench/schema-rules.js';
import {
  isSensitiveFreeTextKey,
  isSensitiveKey,
  PARAM_KEY_PATTERN,
} from '../src/shared/version-redaction-text.js';
import { setOutboundFetchImpl } from '../src/infra/outbound-http.js';
import { createProposalDomains } from '../src/modules/ai-workbench/proposals/domains.js';
import { createToolDispatcher } from '../src/modules/ai-workbench/tools/dispatcher.js';
import { createWriteToolPort } from '../src/modules/ai-workbench/tools/write-tools.js';
import { createPatContext } from './helpers/pat-app.ts';
import {
  BUDGET_PREFIX,
  agentIdByName,
  insertAccessKey,
  insertAiAggregate,
  insertAiModelResource,
  seedAiLog,
  seedUsageCounter,
  setAgentBudgetPolicy,
} from './helpers/budget-fixtures.ts';
import { budgetPeriodRange, beijingDayKey } from '../src/shared/ai/budget-config.js';
import type { PlatformDatabase } from '../src/types/db.js';

type Row = Record<string, unknown>;
const NOW = Date.UTC(2026, 11, 30, 4, 0, 0);
const REPO_ROOT = path.resolve(import.meta.dirname, '..');
const DAY = 24 * 60 * 60_000;

function mkTempDb(t: { after(fn: () => unknown): unknown }): PlatformDatabase {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-aiwb-p4b4s-'));
  fs.chmodSync(dir, 0o700);
  generateSecretKey(path.join(dir, 'secret.key'));
  const { db } = initDb({ dataDir: dir });
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return db as unknown as PlatformDatabase;
}

interface SafetyIds {
  aggregateId: number;
  keyId: number;
  resourceId: number;
  roleId: number;
}

function seedSafetyData(db: PlatformDatabase, now = NOW): SafetyIds {
  const resourceId = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}安全模型`,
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
    name: `${BUDGET_PREFIX}安全聚合`,
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId, model: 'm1', type: 'chat', mapping: 'pub1', priority: 10, weight: 10 },
      ],
      budget,
    },
  });
  // 坏密文占位：只读工具不得依赖解密
  const keyId = insertAccessKey(db, aggregateId, {
    name: 'key-one',
    budgetJson: JSON.stringify(budget),
  });
  const roleId = agentIdByName(db, '通用助手');
  setAgentBudgetPolicy(db, roleId, { rounds: 8, dailyTokens: 1000 });
  seedSafetyUsage(db, { aggregateId, keyId, resourceId, roleId }, now);
  return { aggregateId, keyId, resourceId, roleId };
}

function seedSafetyUsage(db: PlatformDatabase, ids: SafetyIds, now: number): void {
  const dayKey = budgetPeriodRange('day', now).key;
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: ids.aggregateId,
    periodType: 'day',
    periodKey: dayKey,
    requests: 90,
    tokensIn: 95,
    cost: 1,
  });
  seedUsageCounter(db, {
    scopeType: 'key',
    scopeId: ids.keyId,
    periodType: 'day',
    periodKey: dayKey,
    requests: 90,
    tokensIn: 150,
  });
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: ids.roleId,
    periodType: 'day',
    periodKey: dayKey,
    requests: 3,
    tokensIn: 500,
  });
  const createdAt = new Date(now - DAY).toISOString();
  seedAiLog(db, {
    createdAt,
    status: 502,
    durationMs: 1000,
    detail: { upstream_attempts: 2, error: { type: 'upstream_error', code: 502 } },
  });
  seedAiLog(db, { createdAt, status: 200, durationMs: 2000, detail: {} });
}

/* ------------------- AC-01 能力/例外/PAT/契约 ------------------- */

function assertCapabilitySyncDefaults(db: PlatformDatabase): void {
  const declared = [
    ...BUDGET_READ_TOOL_NAMES.map((tool) => {
      const op = TOOL_OPERATIONS[tool];
      return {
        toolName: tool,
        operationId: op.operationId,
        method: op.method,
        path: op.path,
        description: TOOL_DESCRIPTIONS[tool],
        inputSchemaJson: JSON.stringify(TOOL_INPUT_SCHEMAS[tool]),
        risk: 'read' as const,
        elevated: false,
        schemaHash: 'a'.repeat(64),
        source: 'route',
      };
    }),
    ...nonRouteDeclaredCapabilities(),
  ];
  syncCapabilityRegistry(db, declared, 1000);
  for (const tool of BUDGET_READ_TOOL_NAMES) {
    const row = db
      .prepare(
        'SELECT enabled, risk, elevated, source, role_visibility FROM ai_workbench_capabilities WHERE tool_name = ?',
      )
      .get(tool) as Row;
    assert.equal(row.enabled, 1);
    assert.equal(row.risk, 'read');
    assert.equal(row.elevated, 0);
    assert.equal(row.source, 'route');
    assert.equal(row.role_visibility, '[]');
  }
  const nonRoute = nonRouteDeclaredCapabilities().filter((row) =>
    (BUDGET_WRITE_TOOL_NAMES as readonly string[]).includes(row.toolName),
  );
  assert.equal(nonRoute.length, 4);
  for (const tool of BUDGET_WRITE_TOOL_NAMES) {
    const row = db
      .prepare(
        'SELECT enabled, risk, elevated, source, path, role_visibility FROM ai_workbench_capabilities WHERE tool_name = ?',
      )
      .get(tool) as Row;
    assert.equal(row.enabled, 0, '写能力默认停用');
    assert.equal(row.risk, 'write');
    assert.equal(row.elevated, 1);
    assert.equal(row.source, 'tool');
    assert.equal(row.role_visibility, '[]', '无角色可达');
    assert.match(String(row.path), /^tool:budget\//);
    assert.equal(BUDGET_WRITE_TOOL_OPERATIONS[tool].source, 'tool');
  }
}

function assertBudgetDeclarationsAndContracts(): void {
  assert.equal(AI_WORKBENCH_CAPABILITY_EXCEPTIONS.length, 23);
  for (const tool of BUDGET_READ_TOOL_NAMES) {
    const op = TOOL_OPERATIONS[tool];
    const found = AI_WORKBENCH_CAPABILITY_EXCEPTIONS.filter(
      (item) => item.tool === tool && item.path === op.path && item.method === 'GET',
    );
    assert.equal(found.length, 1, tool);
    assert.equal(
      AI_WORKBENCH_BUDGET_ROUTES.find((route) => route.ai.tool === tool)?.ai.risk,
      'read',
    );
    assert.equal(op.method, 'GET');
    assert.equal(isCookieOnlyRoute(op.path, 'GET'), true);
    assert.equal(isCookieOnlyRoute(op.path, 'POST'), true);
  }
  assert.equal(AI_WORKBENCH_BUDGET_ROUTES.length, 3);
  for (const route of AI_WORKBENCH_BUDGET_ROUTES) {
    assert.equal(route.method, 'GET');
    assert.equal(route.ai.risk, 'read');
    assert.deepEqual(route.errors, [401, 403, 405, 422, 500]);
    assert.ok(Object.hasOwn(AI_WORKBENCH_BUDGET_SCHEMAS, String(route.success.schema)));
    assert.ok(Object.hasOwn(AI_WORKBENCH_BUDGET_SCHEMAS, String(route.query)));
  }
  assert.equal(nonRouteDeclaredCapabilities().length, 21, '非路由 21 条');
}

test('AC-01：3 只读能力默认启用、4 写默认停用无角色可达，例外 22 条，PAT Cookie-only，契约 3 条 GET', (t) => {
  const db = mkTempDb(t);
  assertCapabilitySyncDefaults(db);
  assertBudgetDeclarationsAndContracts();
});

/* ------------------- AC-02 静态阈值 / 入参封闭 ------------------- */

function assertBudgetNewFilesClosed(): void {
  const files = [
    ...fs
      .readdirSync(path.join(REPO_ROOT, 'src/modules/ai-workbench/proposals'))
      .filter((name) => name.startsWith('domain-budget-'))
      .map((name) => path.join('src/modules/ai-workbench/proposals', name)),
    'src/modules/ai-workbench/runtime/agent-budget.ts',
    'src/modules/ai-workbench/triggers/agent-budget-gate.ts',
    'src/modules/ai-workbench/outputs/report-budget.ts',
  ];
  assert.ok(files.length >= 9, '本批新文件扫描范围完整');
  const forbidden: Array<[RegExp, string]> = [
    [/process\.env|\.headers\b|\.query\b/, 'env/headers/query'],
    [/\bfetch\s*\(|node:https?(?:'|")|https?\.request|https?\.get\b|undici|axios/, '出站 HTTP'],
    [/child_process|spawnSync|execSync|execFile/, '子进程'],
    [
      /decrypt|credential|secretKey|key_cipher|key_hint|key_digest|access_token/,
      '解密/凭据/敏感列',
    ],
    [/SELECT\s+\*/i, 'SELECT *'],
    [/\bpassword\b|\bapi_key\b/, '凭据列'],
  ];
  for (const rel of files) {
    const source = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    for (const [pattern, label] of forbidden) {
      assert.equal(pattern.test(source), false, `${rel} 不得包含 ${label}`);
    }
  }
}

test('AC-02：阈值全来自冻结常量（无 env/headers/query 读取），只读/写入参封闭', () => {
  for (const tool of BUDGET_READ_TOOL_NAMES) {
    const schema = TOOL_INPUT_SCHEMAS[tool] as Row;
    const props = Object.keys(schema.properties as Row).sort();
    if (tool === 'analyze_ai_usage') assert.deepEqual(props, ['aggregateId', 'days']);
    if (tool === 'detect_ai_spend_anomaly') assert.deepEqual(props, ['days']);
    if (tool === 'get_ai_budget_status') assert.deepEqual(props, ['scope']);
  }
  const dir = path.join(REPO_ROOT, 'src/modules/ai-workbench/budget');
  for (const file of fs.readdirSync(dir)) {
    const source = fs.readFileSync(path.join(dir, file), 'utf8');
    assert.equal(
      /process\.env|\.headers\b|\.query\b/.test(source),
      false,
      `${file} 不得读取 env/headers/query`,
    );
  }
  const copy = fs.readFileSync(path.join(dir, 'copy.ts'), 'utf8');
  assert.ok(copy.includes('Object.freeze({'));
  assert.ok(copy.includes('ratio: 3'));
  assert.ok(copy.includes('maxAnomalies: 20'));
  assertBudgetNewFilesClosed();
  for (const tool of BUDGET_WRITE_TOOL_NAMES) {
    const schema = BUDGET_WRITE_TOOL_INPUT_SCHEMAS[tool] as Row;
    const props = schema.properties as Row;
    assert.equal(schema.additionalProperties as boolean, false);
    if (tool === 'update_aggregate_key_limits')
      assert.deepEqual(Object.keys(props).sort(), [
        'accessId',
        'aggregateId',
        'body',
        'expectedRevision',
      ]);
    if (tool === 'toggle_aggregate_key')
      assert.deepEqual(Object.keys(props).sort(), [
        'accessId',
        'aggregateId',
        'enabled',
        'expectedRevision',
      ]);
    if (tool === 'update_aggregate_routing')
      assert.deepEqual(Object.keys(props).sort(), ['aggregateId', 'body', 'expectedRevision']);
    if (tool === 'update_role_budget')
      assert.deepEqual(Object.keys(props).sort(), ['agentId', 'body', 'expectedRevision']);
  }
});

/* ------------------- AC-18 三层词表 & 信封 ------------------- */

function templateFieldKeys(value: unknown, keys: Set<string>): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    value.forEach((item) => templateFieldKeys(item, keys));
    return;
  }
  const node = value as Row;
  if (typeof node.kind === 'string') {
    if (node.fields && typeof node.fields === 'object') {
      for (const [key, child] of Object.entries(node.fields as Row)) {
        keys.add(key);
        templateFieldKeys(child, keys);
      }
    }
    if (node.item) templateFieldKeys(node.item, keys);
    return;
  }
  for (const [key, child] of Object.entries(node)) {
    keys.add(key);
    templateFieldKeys(child, keys);
  }
}

function schemaPropertyKeys(schema: unknown, keys: Set<string>): void {
  if (Array.isArray(schema)) {
    schema.forEach((item) => schemaPropertyKeys(item, keys));
    return;
  }
  if (!schema || typeof schema !== 'object') return;
  const node = schema as Row;
  if (node.properties && typeof node.properties === 'object') {
    for (const [key, child] of Object.entries(node.properties as Row)) {
      keys.add(key);
      schemaPropertyKeys(child, keys);
    }
  }
  for (const key of ['items', 'additionalProperties', 'oneOf', 'anyOf', 'allOf']) {
    if (node[key] !== undefined) schemaPropertyKeys(node[key], keys);
  }
}

function responseSchemaKeys(): Set<string> {
  const keys = new Set<string>();
  for (const schema of Object.values(AI_WORKBENCH_BUDGET_SCHEMAS)) schemaPropertyKeys(schema, keys);
  for (const template of [
    ANALYZE_AI_USAGE_TEMPLATE,
    DETECT_AI_SPEND_ANOMALY_TEMPLATE,
    GET_AI_BUDGET_STATUS_TEMPLATE,
  ]) {
    templateFieldKeys(template, keys);
  }
  for (const tool of BUDGET_READ_TOOL_NAMES) schemaPropertyKeys(TOOL_INPUT_SCHEMAS[tool], keys);
  for (const tool of BUDGET_WRITE_TOOL_NAMES)
    schemaPropertyKeys(BUDGET_WRITE_TOOL_INPUT_SCHEMAS[tool], keys);
  // 4 写 dryRun 投影键（真实 diff 形状：密钥视图 / 路由目标 / 角色 before-after-current）
  const view = [
    'budgetEnabled',
    'dailyTokens',
    'monthlyTokens',
    'dailyCost',
    'monthlyCost',
    'softPercent',
    'hardAction',
    'quotaEnabled',
    'rpm',
    'tpm',
    'concurrency',
  ];
  const diffKeys = [
    'before',
    'after',
    'current',
    'changes',
    'field',
    'from',
    'to',
    'added',
    'removed',
    'changed',
    'mode',
    'targetCount',
    'resourceId',
    'model',
    'targetType',
    'mapping',
    'priority',
    'weight',
    'enabled',
    'dailyTokens',
    'monthlyTokens',
    'dayUsedTokens',
    'monthUsedTokens',
    ...view,
  ];
  diffKeys.forEach((key) => keys.add(key));
  return keys;
}

function assertKeysPassLayers(keys: Set<string>): void {
  assert.ok(keys.size > 80);
  for (const key of keys) {
    assert.deepEqual(scanSensitive({ [key]: 'plain' }), [], `模板/契约键 ${key} 触碰投影词表`);
    assert.equal(isSensitiveKey(key), false, `键 ${key} 触碰结构化词表`);
    assert.equal(isSensitiveFreeTextKey(key), false, `键 ${key} 触碰自由文本词表`);
    assert.equal(new RegExp(PARAM_KEY_PATTERN, 'gi').test(key), false, `键 ${key} 触碰参数模式`);
  }
  for (const template of [
    ANALYZE_AI_USAGE_TEMPLATE,
    DETECT_AI_SPEND_ANOMALY_TEMPLATE,
    GET_AI_BUDGET_STATUS_TEMPLATE,
  ]) {
    for (const reserved of RESERVED_ENVELOPE_KEYS) {
      assert.equal(Object.hasOwn(template, reserved), false, `模板不得含保留键 ${reserved}`);
    }
  }
}

function assertNegativeWordControls(): void {
  for (const key of ['key', 'keyId', 'fooKey', 'accessKey']) {
    assert.ok(scanSensitive({ [key]: 'plain' }).length > 0, `投影层应命中 ${key}`);
  }
  assert.equal(isSensitiveKey('accessKey'), true);
  assert.equal(isSensitiveKey('fooToken'), true);
  assert.equal(isSensitiveFreeTextKey('token'), true);
  assert.equal(isSensitiveFreeTextKey('accessToken'), true);
  assert.equal(forbiddenSchemaPropertyName('keyId'), 'keyId');
  assert.equal(forbiddenSchemaPropertyName('tokensIn'), 'tokensIn');
  assert.equal(forbiddenSchemaPropertyName('accessId'), undefined);
  assert.equal(forbiddenSchemaPropertyName('dailyTokens'), undefined);
  for (const reserved of ['role', 'type', 'source', 'tool', 'content']) {
    assert.equal(RESERVED_ENVELOPE_KEYS.has(reserved), true, `保留键 ${reserved}`);
  }
}

function schemaPropertyNameSet(schema: unknown): Set<string> {
  const props = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) node.forEach(visit);
    else if (node && typeof node === 'object') {
      const obj = node as Row;
      if (obj.properties && typeof obj.properties === 'object') {
        for (const [name, child] of Object.entries(obj.properties as Row)) {
          props.add(name);
          visit(child);
        }
      }
      for (const [key, child] of Object.entries(obj)) {
        if (key !== 'properties') visit(child);
      }
    }
  };
  visit(schema);
  return props;
}

function assertInputSchemasClean(): void {
  for (const tool of [...BUDGET_READ_TOOL_NAMES, ...BUDGET_WRITE_TOOL_NAMES]) {
    const schema =
      tool in TOOL_INPUT_SCHEMAS
        ? TOOL_INPUT_SCHEMAS[tool as keyof typeof TOOL_INPUT_SCHEMAS]
        : BUDGET_WRITE_TOOL_INPUT_SCHEMAS[tool as keyof typeof BUDGET_WRITE_TOOL_INPUT_SCHEMAS];
    const props = schemaPropertyNameSet(schema);
    for (const name of props) {
      assert.equal(
        forbiddenSchemaPropertyName(name),
        undefined,
        `${tool} 属性 ${name} 触碰入参黑名单`,
      );
    }
    const desc = String(
      tool in TOOL_DESCRIPTIONS
        ? TOOL_DESCRIPTIONS[tool as keyof typeof TOOL_DESCRIPTIONS]
        : BUDGET_WRITE_TOOL_DESCRIPTIONS[tool as keyof typeof BUDGET_WRITE_TOOL_DESCRIPTIONS],
    );
    assert.equal(/token|secret|cookie|\/api\/v1/i.test(desc), false, `${tool} 描述含敏感词`);
    assert.equal(props.has('keyId'), false);
    assert.equal(props.has('tokensIn'), false);
  }
}

function assertCodeValuesSafe(): void {
  for (const code of [...BUDGET_RECOMMENDATION_CODES, ...Object.keys(BUDGET_ANOMALY_MESSAGES)]) {
    assert.equal(new RegExp(`${code}\\s*[:=]`).test(`${code}=x`), true, '对照');
    assert.equal(
      new RegExp(`${code}\\s*[:=]`).test(`"recommendationCode":"${code}","message"`),
      false,
    );
  }
}

test('AC-18：三层词表逐键通过（模板/契约/入参/dryRun），负向对照命中，保留键禁用', () => {
  assertKeysPassLayers(responseSchemaKeys());
  assertNegativeWordControls();
  assertInputSchemasClean();
  assertCodeValuesSafe();
});

function readEnvelopeCases(): Array<{ tool: string; args: Row; label: string }> {
  return [
    { tool: 'analyze_ai_usage', args: { days: 30 }, label: 'analyze-normal' },
    {
      tool: 'analyze_ai_usage',
      args: { days: 30, aggregateId: 999999 },
      label: 'analyze-target-missing',
    },
    { tool: 'analyze_ai_usage', args: { days: 7 }, label: 'analyze-7d' },
    { tool: 'detect_ai_spend_anomaly', args: { days: 30 }, label: 'anomaly-normal' },
    { tool: 'detect_ai_spend_anomaly', args: { days: 7 }, label: 'anomaly-7d' },
    { tool: 'detect_ai_spend_anomaly', args: { days: 90 }, label: 'anomaly-90d' },
    { tool: 'get_ai_budget_status', args: {}, label: 'status-all' },
    { tool: 'get_ai_budget_status', args: { scope: 'key' }, label: 'status-key' },
    { tool: 'get_ai_budget_status', args: { scope: 'aggregate' }, label: 'status-aggregate' },
  ];
}

function assertEnvelopeBuilt(tool: string, result: Row, label: string): Row {
  const built = buildToolResultEnvelope({ seq: 1, tool, result });
  assert.ok(built, `${label} 经真实信封不得被屏蔽`);
  const parsed = JSON.parse(String(built.envelope.content)) as Row;
  assert.equal(JSON.stringify(parsed).includes('⟦••••⟧'), false, `${label} 无整值替换`);
  assert.deepEqual(scanSensitive(parsed), [], `${label} scanSensitive 为空`);
  return parsed;
}

function assertAnomalyEnvelope(parsed: Row, label: string): void {
  assert.equal(parsed.hasAnomaly, true, `${label} 有异常`);
  const anomalies = parsed.anomalies as Row[];
  assert.ok(anomalies.length >= 1, `${label} anomalies 非空`);
  const spike = anomalies.find((item) => item.anomalyCode === 'request_spike');
  assert.ok(spike, `${label} 必须给出 request_spike`);
  assert.equal(spike.message, BUDGET_ANOMALY_MESSAGES.request_spike, `${label} 异常文案可读`);
  assert.equal((spike.message as string).length > 0, true, `${label} message 非空`);
  for (const item of anomalies) {
    const message = BUDGET_ANOMALY_MESSAGES[String(item.anomalyCode)];
    assert.ok(message, `${label} anomalyCode 为封闭枚举`);
    assert.equal(item.message, message, `${label} message 与固定文案一致`);
  }
}

function assertReadEnvelopeCases(db: PlatformDatabase, ids: { aggregateId: number }): void {
  const rec = runBudgetRead(db, 'analyze_ai_usage', { days: 30 }, () => NOW);
  assert.ok((rec.recommendations as Row[]).length > 0);
  const dayKeys = Array.from({ length: 31 }, (_, index) => beijingDayKey(NOW - (index + 1) * DAY));
  for (const key of dayKeys.slice(1, 31)) {
    seedUsageCounter(db, {
      scopeType: 'aggregate',
      scopeId: ids.aggregateId,
      periodType: 'day',
      periodKey: key,
      requests: 100,
    });
  }
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: ids.aggregateId,
    periodType: 'day',
    periodKey: dayKeys[0],
    requests: 1000,
  });
  const cases = readEnvelopeCases();
  for (const item of cases) {
    const result = runBudgetRead(db, item.tool, item.args, () => NOW);
    const parsed = assertEnvelopeBuilt(item.tool, result, item.label);
    assert.equal(parsed.ok, result.ok, item.label);
    assert.equal(parsed.summary, result.summary, item.label);
    if (item.label === 'analyze-normal') {
      const recommendations = parsed.recommendations as Array<Record<string, unknown>>;
      assert.ok(
        recommendations.some((rec) => rec.recommendationCode === 'budget_near_limit'),
        '建议码 budget_near_limit 可读',
      );
    }
    if (item.label === 'analyze-target-missing') {
      assert.equal((parsed.errors as Row[])[0]?.errorCode, 'target_not_found');
      assert.equal((parsed.errors as Row[])[0]?.message, BUDGET_ERROR_MESSAGES.target_not_found);
    }
    if (item.label.startsWith('anomaly-')) assertAnomalyEnvelope(parsed, item.label);
    if (item.label === 'status-all') {
      assert.ok(JSON.stringify(parsed).includes('targetType'), 'routing targetType 在模型路径可见');
    }
  }
  assert.equal(cases.length, 9, '9 只读例');
}

function assertWriteEnvelopes(written: Array<{ tool: string; result: Row }>): void {
  for (const item of written) {
    const parsed = assertEnvelopeBuilt(item.tool, item.result, item.tool);
    const proposal = parsed.proposal as Row;
    assert.equal(typeof proposal.id, 'number');
    assert.match(String(proposal.number), /^PB-\d{6}$/);
    assert.equal(proposal.status, 'awaiting_approval');
    assert.equal(proposal.risk, 'write');
    assert.equal(proposal.elevated, true);
    assert.equal(proposal.requiresConfirm, true);
    assert.ok(String(proposal.title).includes('提案'));
    if (item.tool === 'update_aggregate_key_limits' || item.tool === 'toggle_aggregate_key') {
      assert.match(String(proposal.title), /#\d+/);
    }
  }
  assert.equal(written.length, 4);
}

function assertEnvelopeClosedAndReserved(): void {
  for (const bad of ['sk-abcdefghijklmnopqrstuvwxyz', 'Bearer abcdef', 'token=abcdef']) {
    assert.equal(
      buildToolResultEnvelope({
        seq: 1,
        tool: 'analyze_ai_usage',
        result: { summary: bad, ok: true },
      }),
      undefined,
      bad,
    );
  }
  const stripped = buildToolResultEnvelope({
    seq: 1,
    tool: 'analyze_ai_usage',
    result: {
      safe: 'ok',
      type: 'x',
      role: 'r',
      tool: 't',
      source: 's',
      content: 'c',
      trust: 'u',
      truncated: true,
      seq: 9,
    },
  });
  assert.ok(stripped);
  const parsedStripped = JSON.parse(String(stripped.envelope.content)) as Row;
  assert.deepEqual(parsedStripped, { safe: 'ok' });
}

test('AC-18：信封十三例（9 只读 + 4 写，建议码/异常码可读与既有形状可达）与凭据关闭', async (t) => {
  const db = mkTempDb(t);
  const ids = seedSafetyData(db);
  assertReadEnvelopeCases(db, ids);
  assertWriteEnvelopes(await createWriteEnvelopeCases(t));
  assertEnvelopeClosedAndReserved();
});

function seedWriteCaps(db: PlatformDatabase): void {
  const cap = db.prepare(
    `INSERT INTO ai_workbench_capabilities
      (tool_name, operation_id, method, path, description, input_schema, risk, elevated, enabled,
       role_visibility, source, schema_hash, stale, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'write', 1, 1, '[]', 'tool', ?, 0, ?, ?)`,
  );
  for (const tool of BUDGET_WRITE_TOOL_NAMES) {
    const op = BUDGET_WRITE_TOOL_OPERATIONS[tool];
    cap.run(
      tool,
      op.operationId,
      op.method,
      op.path,
      BUDGET_WRITE_TOOL_DESCRIPTIONS[tool],
      JSON.stringify(BUDGET_WRITE_TOOL_INPUT_SCHEMAS[tool]),
      'b'.repeat(64),
      NOW,
      NOW,
    );
  }
}

function writeEnvelopeDomains(db: PlatformDatabase) {
  return createProposalDomains({
    db,
    resourcesNormalizeDeps: null,
    resourcesWrite: { create: () => null, update: () => null, remove: () => null },
    aggregates: {
      setEnabled: () => null,
      aiBudgetUpdate: () => null,
      remove: () => null,
      findInternalById: () => null,
      update: () => ({}),
    },
    accessKeys: { update: () => ({}), setEnabled: () => ({}) },
    subscriptions: {
      update: async () => null,
      setEnabled: async () => null,
      remove: async () => null,
      findNameById: () => null,
    },
    monitors: { create: async () => null, update: async () => null, setEnabled: async () => null },
    maintenance: { create: () => null },
    statusEvents: { create: () => null },
    monitorIdsNow: () => new Set<number>(),
    groupsNow: () => new Set<string>(),
    now: () => NOW,
  } as never);
}

function envelopeWriteCall(db: PlatformDatabase, ids: SafetyIds, resource2: number) {
  const domains = writeEnvelopeDomains(db);
  const executor = {
    db,
    audit: { write: () => true },
    warn: () => {},
    now: () => NOW,
    domains,
    reloadCapability: (tool: string) =>
      db
        .prepare(
          'SELECT enabled, stale, schema_hash, input_schema FROM ai_workbench_capabilities WHERE tool_name = ?',
        )
        .get(tool) as
        { enabled: number; stale: number; schema_hash: string; input_schema: string } | undefined,
  };
  const dispatcher = createToolDispatcher({
    db,
    clock: () => NOW,
    writeTools: createWriteToolPort(executor as never),
  });
  const conv = db
    .prepare(
      "INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES ('信封会话', ?, ?)",
    )
    .run(NOW, NOW) as { lastInsertRowid: number | bigint };
  const run = db
    .prepare(
      `INSERT INTO ai_workbench_runs (conversation_id, source, agent_id, agent_reason, status, input, title, model, started_by, started_at, created_at)
     VALUES (?, 'conversation', NULL, 'auto', 'running', '信封', '运行', 'm', 'admin', ?, ?)`,
    )
    .run(Number(conv.lastInsertRowid), NOW, NOW) as { lastInsertRowid: number | bigint };
  return { ids, resource2, runId: Number(run.lastInsertRowid), dispatcher };
}

async function createWriteEnvelopeCases(t: {
  after(fn: () => unknown): unknown;
}): Promise<Array<{ tool: string; result: Row }>> {
  const db = mkTempDb(t);
  const ids = seedSafetyData(db);
  const resource2 = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}安全模型二`,
    models: [{ model: 'm2', mappings: ['pub2'], type: 'chat', enabled: true }],
  });
  seedWriteCaps(db);
  const { runId, dispatcher } = envelopeWriteCall(db, ids, resource2);
  const target = {
    resourceId: resource2,
    model: 'm2',
    type: 'chat',
    mapping: 'pub2',
    priority: 10,
    weight: 10,
  };
  const cases: Array<[string, Row]> = [
    [
      'update_aggregate_key_limits',
      {
        aggregateId: ids.aggregateId,
        accessId: ids.keyId,
        body: { budget: { enabled: true, dailyTokens: 50 } },
      },
    ],
    ['toggle_aggregate_key', { aggregateId: ids.aggregateId, accessId: ids.keyId, enabled: false }],
    [
      'update_aggregate_routing',
      { aggregateId: ids.aggregateId, body: { mode: 'regular', targets: [target] } },
    ],
    ['update_role_budget', { agentId: ids.roleId, body: { dailyTokens: 555 } }],
  ];
  const out: Array<{ tool: string; result: Row }> = [];
  for (const [tool, args] of cases) {
    const result = (await dispatcher({
      toolName: tool,
      args,
      allowedTools: [...BUDGET_WRITE_TOOL_NAMES],
      signal: new AbortController().signal,
      context: { runId, actor: 'admin' },
    })) as Row;
    out.push({ tool, result });
  }
  return out;
}

/* ------------------- AC-19 SQL 白名单 / 快照 / 零副作用 ------------------- */

function snapshotAllTables(db: PlatformDatabase): Record<string, string> {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )
    .all() as Array<{ name: string }>;
  const out: Record<string, string> = {};
  for (const { name } of tables) {
    const rows = db.prepare(`SELECT * FROM "${name}"`).all() as Row[];
    out[name] = JSON.stringify(rows.map((row) => JSON.stringify(row)).sort());
  }
  return out;
}

function seedOtherTables(db: PlatformDatabase): void {
  const ts = new Date(NOW).toISOString();
  db.prepare(
    "INSERT INTO audit_logs (created_at, action, target_type, target_id, target_name, detail, username) VALUES (?, 'fixture.action', 'fixture', 1, 'fixture', '{}', 'test')",
  ).run(ts);
  db.prepare(
    "INSERT INTO ai_workbench_knowledge_chunks (doc_path, doc_version, chunk_index, title, content, built_at) VALUES ('docs/fixture.md', 'v1', 0, 'fixture', 'fixture content', 1)",
  ).run();
  db.prepare(
    "INSERT INTO notification_deliveries (created_at, event_type, object_name, channel_id, channel_name, result) VALUES (?, 'fixture', 'fixture', 1, 'fixture', 'ok')",
  ).run(ts);
  const conv = db
    .prepare(
      "INSERT INTO ai_workbench_conversations (title, created_at, updated_at) VALUES ('fixture-conv', 1, 1)",
    )
    .run() as { lastInsertRowid: number | bigint };
  db.prepare(
    "INSERT INTO ai_workbench_messages (conversation_id, role, content, created_at) VALUES (?, 'user', 'fixture', 1)",
  ).run(Number(conv.lastInsertRowid));
  const run = db
    .prepare(
      "INSERT INTO ai_workbench_runs (conversation_id, source, status, input, title, model, started_by, created_at) VALUES (?, 'conversation', 'completed', 'fixture', 'fixture', 'm', 'admin', 1)",
    )
    .run(Number(conv.lastInsertRowid)) as { lastInsertRowid: number | bigint };
  db.prepare(
    "INSERT INTO ai_workbench_run_events (run_id, seq, type, payload, created_at) VALUES (?, 1, 'run.started', '{}', 1)",
  ).run(Number(run.lastInsertRowid));
  db.prepare(
    "INSERT INTO ai_workbench_proposals (number_text, run_id, tool_name, operation_id, method, path, capability_hash, kind, target_type, target_id, title, payload, summary, risk, elevated, origin, created_by, created_at, updated_at) VALUES ('PB-999999', NULL, 'fixture', 'fixtureOp', 'POST', '/fixture', ?, 'config', 'aggregate', '1', 'fixture', '{}', 'fixture', 'write', 1, '[]', 'admin', 1, 1)",
  ).run('c'.repeat(64));
  db.prepare(
    "INSERT INTO ai_workbench_triggers (name, type, schedule, event_key, filter, agent_id, prompt_template, delivery, dedupe, enabled, created_by, created_at, updated_at) VALUES ('fixture-trig', 'cron', '0 9 * * *', NULL, '{}', NULL, 'fixture', '{}', '{}', 1, 'test', 1, 1)",
  ).run();
  db.prepare(
    "INSERT INTO ai_workbench_outputs (type, title, definition, schedule, delivery, enabled, created_by, created_at, updated_at) VALUES ('report', 'fixture-output', '{\"reportKind\":\"ai_cost\",\"period\":\"day\"}', '0 9 * * *', '{}', 1, 'test', 1, 1)",
  ).run();
}

interface SqlSpyResult {
  sqls: string[];
  execCalls: number;
  prepareRunCalls: number;
}

function runReadsWithSqlSpy(db: PlatformDatabase, aggregateId: number): SqlSpyResult {
  const sqls: string[] = [];
  let execCalls = 0;
  let prepareRunCalls = 0;
  const origPrepare = db.prepare.bind(db);
  const origExec = db.exec.bind(db);
  db.prepare = ((sql: string) => {
    sqls.push(sql);
    const stmt = origPrepare(sql);
    const run = stmt.run.bind(stmt);
    stmt.run = ((...params: unknown[]) => {
      prepareRunCalls += 1;
      return (run as (...args: unknown[]) => unknown)(...params);
    }) as typeof stmt.run;
    return stmt;
  }) as PlatformDatabase['prepare'];
  db.exec = ((sql: string) => {
    execCalls += 1;
    return origExec(sql);
  }) as PlatformDatabase['exec'];
  try {
    for (let round = 0; round < 3; round += 1) {
      for (const tool of BUDGET_READ_TOOL_NAMES) {
        assert.equal(runBudgetRead(db, tool, {}, () => NOW).ok, true, tool);
      }
      runBudgetRead(db, 'analyze_ai_usage', { days: 30, aggregateId }, () => NOW);
    }
  } finally {
    db.prepare = origPrepare;
    db.exec = origExec;
  }
  return { sqls, execCalls, prepareRunCalls };
}

function assertSqlWhitelist(spy: SqlSpyResult): void {
  assert.ok(spy.sqls.length > 20);
  assert.equal(spy.execCalls, 0, 'exec 零调用');
  assert.equal(spy.prepareRunCalls, 0, '无 prepare().run 写操作');
  for (const sql of spy.sqls) {
    assert.match(sql.trimStart(), /^SELECT\b/i, `非 SELECT：${sql.slice(0, 40)}`);
    assert.equal(/\bSELECT\s+\*/i.test(sql), false, '不得 SELECT *');
    assert.equal(
      /\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|PRAGMA)\b/i.test(sql.replace(/'[^']*'/g, '')),
      false,
      '不得含写语句',
    );
    for (const forbidden of [
      'key_cipher',
      'key_hint',
      'key_digest',
      'access_token',
      'system_prompt',
      'config_encrypted',
    ]) {
      assert.equal(sql.includes(forbidden), false, `SQL 含禁用列 ${forbidden}`);
    }
    assert.equal(/\bslug\b/.test(sql), false, 'SQL 不得读 slug');
    if (/FROM\s+aggregate_access_keys/i.test(sql)) {
      assert.equal(/\bname\b/.test(sql), false, '密钥私有 SQL 不读 name');
    }
  }
}

test('AC-19：三工具三次调用 SQL 仅 SELECT（无 * / 禁用列）、库表逐行零变化、零出站/解密/模型/通知', (t) => {
  const db = mkTempDb(t);
  const ids = seedSafetyData(db);
  seedOtherTables(db);
  const before = snapshotAllTables(db);
  const outbound: unknown[] = [];
  setOutboundFetchImpl((input: unknown) => {
    outbound.push(input);
    throw new Error('unexpected outbound');
  });
  t.after(() => setOutboundFetchImpl(null));
  const originalFetch = globalThis.fetch;
  let globalFetchCalls = 0;
  globalThis.fetch = ((...args: unknown[]) => {
    globalFetchCalls += 1;
    return originalFetch(...(args as Parameters<typeof fetch>));
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  assertSqlWhitelist(runReadsWithSqlSpy(db, ids.aggregateId));
  assert.equal(outbound.length, 0, '出站零调用');
  assert.equal(globalFetchCalls, 0, '全局 fetch 零调用');
  assert.deepEqual(snapshotAllTables(db), before, '库表逐行零变化');
});

/* ------------------- AC-23 HTTP 矩阵与同源 ------------------- */

function stripTiming(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripTiming);
  if (value && typeof value === 'object') {
    const out: Row = {};
    for (const [key, child] of Object.entries(value as Row)) {
      if (key === 'checkedAt' || key === 'latencyMs' || key === 'summary' || key === 'limitAt')
        continue;
      out[key] = stripTiming(child);
    }
    return out;
  }
  return value;
}

function stripVolatile(value: Row): Row {
  return stripTiming(value) as Row;
}

// prettier-ignore
const HTTP_BUDGET = { enabled: true, dailyTokens: 100, monthlyTokens: null, dailyCost: null, monthlyCost: null, softPercent: 80, hardAction: 'reject' };

function seedHttpWorld(db: PlatformDatabase, now: number): { aggregateId: number; roleId: number } {
  const resourceId = insertAiModelResource(db, {
    name: `${BUDGET_PREFIX}HTTP模型`,
    models: [{ model: 'm1', mappings: ['pub1'], type: 'chat', enabled: true }],
  });
  const budget = HTTP_BUDGET;
  const aggregateId = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}HTTP聚合`,
    config: {
      mode: 'primary_backup',
      targets: [
        { resourceId, model: 'm1', type: 'chat', mapping: 'pub1', priority: 10, weight: 10 },
      ],
      budget,
    },
  });
  const keyId = insertAccessKey(db, aggregateId, {
    name: 'http-key',
    budgetJson: JSON.stringify({ ...budget, dailyTokens: 10 }),
  });
  const roleId = agentIdByName(db, '通用助手');
  setAgentBudgetPolicy(db, roleId, { rounds: 8, dailyTokens: 1000 });
  const dayKey = budgetPeriodRange('day', now).key;
  seedUsageCounter(db, {
    scopeType: 'aggregate',
    scopeId: aggregateId,
    periodType: 'day',
    periodKey: dayKey,
    requests: 50,
    tokensIn: 90,
  });
  seedUsageCounter(db, {
    scopeType: 'key',
    scopeId: keyId,
    periodType: 'day',
    periodKey: dayKey,
    tokensIn: 20,
  });
  seedUsageCounter(db, {
    scopeType: 'workbench',
    scopeId: roleId,
    periodType: 'day',
    periodKey: dayKey,
    requests: 2,
    tokensIn: 500,
  });
  seedAiLog(db, {
    createdAt: new Date(Date.now() - DAY).toISOString(),
    status: 502,
    durationMs: 500,
    detail: { error: { type: 'upstream_error', code: 502 } },
  });
  return { aggregateId, roleId };
}

type PatCtx = Awaited<ReturnType<typeof createPatContext>>;

async function assertHttpAuthMatrix(
  pat: PatCtx,
  db: PlatformDatabase,
  endpoints: Array<[string, Row]>,
  ro: string,
  rw: string,
): Promise<void> {
  for (const [url] of endpoints) {
    assert.equal((await pat.inject('GET', url)).statusCode, 401, `匿名 ${url}`);
    for (const token of [ro, rw]) {
      const denied = await pat.inject('GET', url, {
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(denied.statusCode, 403, `PAT ${url}`);
    }
  }
  const auditRows = db
    .prepare("SELECT detail FROM audit_logs WHERE action = 'pat.write_denied'")
    .all() as Array<{ detail: string }>;
  assert.equal(auditRows.length >= endpoints.length, true, '每路径至少一条拒绝审计');
  const parsedDetails = auditRows.map((row) => JSON.parse(row.detail) as Row);
  for (const [url] of endpoints) {
    const pathname = url.split('?')[0];
    assert.ok(
      parsedDetails.find((detail) => detail.path === pathname && detail.reason === 'cookie_only'),
      `缺少 cookie_only 审计 ${pathname}`,
    );
  }
}

const TOOL_BY_PATH: Record<string, string> = {
  '/api/v1/ai-workbench/forensics/ai-usage-analysis': 'analyze_ai_usage',
  '/api/v1/ai-workbench/forensics/ai-spend-anomaly': 'detect_ai_spend_anomaly',
  '/api/v1/ai-workbench/forensics/ai-budget-status': 'get_ai_budget_status',
};

async function assertHttpSameSource(
  pat: PatCtx,
  db: PlatformDatabase,
  endpoints: Array<[string, Row]>,
): Promise<void> {
  for (const [url, args] of endpoints) {
    const pathname = url.split('?')[0];
    const ok = await pat.request('GET', url);
    assert.equal(ok.statusCode, 200, `${url} ${ok.body}`);
    assert.match(String(ok.headers['cache-control']), /no-store/);
    const body = ok.json() as { data: Row };
    const direct = runBudgetRead(db, TOOL_BY_PATH[pathname], args, () => Date.now());
    assert.deepEqual(stripVolatile(body.data), stripVolatile(direct), `${pathname} 与工具同源`);
    assert.equal(JSON.stringify(body.data).includes('https://'), false);
    assert.equal(JSON.stringify(body.data).includes('slug'), false);
    assert.equal(
      (await pat.request('POST', pathname, { body: {} })).statusCode,
      405,
      `POST ${pathname} 405`,
    );
  }
}

async function assertHttpBadQueries(pat: PatCtx): Promise<void> {
  for (const url of [
    '/api/v1/ai-workbench/forensics/ai-usage-analysis?days=15',
    '/api/v1/ai-workbench/forensics/ai-budget-status?unknownParam=aiwb-p4b4-sentinel',
    '/api/v1/ai-workbench/forensics/ai-usage-analysis?days=30&extra=1',
  ]) {
    const bad = await pat.request('GET', url);
    assert.equal(bad.statusCode, 422, `${url} ${bad.body}`);
    const err = (bad.json() as { error: Row }).error;
    assert.ok(
      ['validation_failed', 'unknown_query_parameter'].includes(String(err.code)),
      String(err.code),
    );
    assert.equal(bad.body.includes('aiwb-p4b4-sentinel'), false, '不回显原值');
  }
}

test('AC-23：匿名 401、PAT 403（cookie_only 审计）、非法/多余 query 422、405、200 no-store 与工具同源', async (t) => {
  const pat = await createPatContext(t);
  const db = pat.db as unknown as PlatformDatabase;
  seedHttpWorld(db, Date.now());
  const ro = await pat.createToken({ name: 'budget-ro', permission: 'readonly' });
  const rw = await pat.createToken({ name: 'budget-rw', permission: 'readwrite' });
  const endpoints: Array<[string, Row]> = [
    ['/api/v1/ai-workbench/forensics/ai-usage-analysis?days=30', { days: 30 }],
    ['/api/v1/ai-workbench/forensics/ai-spend-anomaly?days=30', { days: 30 }],
    ['/api/v1/ai-workbench/forensics/ai-budget-status', {}],
  ];
  await assertHttpAuthMatrix(pat, db, endpoints, ro.token, rw.token);
  await assertHttpSameSource(pat, db, endpoints);
  await assertHttpBadQueries(pat);
});

test('AC-23/AC-18：凭据样式残留 → 工具 closed、HTTP 500 固定全局文案', async (t) => {
  const pat = await createPatContext(t);
  const db = pat.db as unknown as PlatformDatabase;
  seedHttpWorld(db, Date.now());
  const badId = insertAiAggregate(db, {
    name: `${BUDGET_PREFIX}sk-abcdefghijklmnopqrst`,
    config: {},
  });
  assert.ok(badId > 0);
  assert.throws(
    () => runBudgetRead(db, 'get_ai_budget_status', {}, () => Date.now()),
    (err: { code?: string; message?: string }) =>
      err.code === 'closed' && /结果未通过安全复扫/.test(String(err.message)),
  );
  const res = await pat.request('GET', '/api/v1/ai-workbench/forensics/ai-budget-status');
  assert.equal(res.statusCode, 500, res.body);
  const err = (res.json() as { error: Row }).error;
  assert.equal(err.code, 'internal_error');
  assert.equal(err.message, '服务器内部错误');
  assert.equal(res.body.includes('结果未通过安全复扫'), false);
  assert.equal(res.body.includes('sk-'), false);
});

/* ------------------- AC-15 / AC-22 / AC-25 / AC-26 静态锁 ------------------- */

function readRepo(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

test('AC-15/AC-25：恢复口径文案、无临时标记字段/新表/新迁移，不兼容结论与审计动作 +1', (t) => {
  const common = readRepo('src/modules/ai-workbench/proposals/domain-budget-common.ts');
  assert.ok(common.includes('执行后立即生效；系统不自动恢复；恢复需再次提案或到管理端操作'));
  for (const file of [
    'domain-budget-keys.ts',
    'domain-budget-routing-view.ts',
    'domain-budget-role.ts',
  ]) {
    const source = readRepo(`src/modules/ai-workbench/proposals/${file}`);
    assert.ok(source.includes('BUDGET_RECOVERY_CLAUSE'), `${file} 摘要带恢复条款`);
    assert.equal(
      /temporary|expireAt|restoreAt|freezeUntil/i.test(source),
      false,
      `${file} 无临时标记字段`,
    );
  }
  const migrationFiles = fs
    .readdirSync(path.join(REPO_ROOT, 'src/platform/migrations/sql'))
    .filter((name) => /^\d+_.*\.sql$/.test(name));
  const numbers = migrationFiles.map((name) => Number(name.slice(0, 3)));
  assert.equal(Math.max(...numbers), 24, '迁移至 024（2027-01-02 清理）');
  const db = mkTempDb(t);
  const tables = db
    .prepare(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
    )
    .get() as { n: number };
  assert.equal(Number(tables.n), 72, '表 72（批 7）');
  const auditLabels = readRepo('web/src/pages/logs/logs-labels.ts');
  const workbenchLabels = readRepo('web/src/pages/logs/logs-workbench-labels.ts');
  assert.ok(auditLabels.includes("'ai.agent.budget_update': '更新角色预算'"));
  assert.ok(workbenchLabels.includes("'ai.agent.budget_update': 'neutral'"));
  assert.ok(workbenchLabels.includes("ai_agent: '角色'"));
  const webBudgetToolsInLogs = (
    readRepo('web/src/pages/ai-workbench/use-send-message.ts').match(/agent_budget_exceeded/g) ?? []
  ).length;
  assert.equal(webBudgetToolsInLogs, 0, '前端不新增错误码表条目，未知码透传 message');
  assert.ok(
    readRepo('web/src/pages/ai-workbench/use-send-message.ts').includes(
      'error.status >= 400 ? error.message : null',
    ),
  );
});

function assertDocsUpdated(): void {
  const mcp = readRepo('docs/ai-workbench-mcp.md');
  for (const needle of [
    '只读能力 43 项',
    '写 / 删除提案能力 33 项',
    '知识检索 + 22 条精确三元组',
    '3 个预算管家只读能力',
    '预算管家启动期幂等追加 3 个预算只读工具',
    '预算管家四件',
    'AI 预算管家（Phase 4 批 4）',
    'agent_budget_exceeded',
    '只保存不执行',
    '工作台用量未定价、不占网关预算拦截',
    '执行后立即生效；系统不自动恢复；恢复需再次提案或到管理端操作',
  ]) {
    assert.ok(mcp.includes(needle), `mcp 文档缺：${needle}`);
  }
  const usage = readRepo('docs/usage.md');
  for (const needle of [
    'AI 预算管家（Phase 4 批 4）',
    '费用周报 / 月报',
    'agent_budget_exceeded',
    '该角色的预算用尽，可调整预算后再试',
    '工作台用量未定价，不计入费用',
    '角色预算',
    '系统不自动恢复',
    '恢复需再次提案',
    '128 KiB',
  ]) {
    assert.ok(usage.includes(needle), `usage 文档缺：${needle}`);
  }
  const arch = readRepo('docs/architecture.md');
  for (const needle of ['229 路径', '286', '例外 23 条', '预算管家']) {
    assert.ok(arch.includes(needle), `architecture 文档缺：${needle}`);
  }
}

test('AC-22：文档命中计数/条目/恢复口径/报表说明，生成物与基线存在', () => {
  assertDocsUpdated();
  assert.ok(fs.existsSync(path.join(REPO_ROOT, 'contracts/openapi.json')));
  const openapi = JSON.parse(readRepo('contracts/openapi.json')) as { paths: Row };
  for (const tool of BUDGET_READ_TOOL_NAMES) {
    const op = TOOL_OPERATIONS[tool];
    assert.ok(Object.hasOwn(openapi.paths, op.path), `openapi 缺 ${op.path}`);
  }
  const generated = readRepo('web/src/lib/contracts/generated.ts');
  assert.ok(generated.includes('AiWorkbenchBudgetUsageAnalysisResponse'));
  assert.ok(generated.includes('AiWorkbenchBudgetSpendAnomalyResponse'));
  assert.ok(generated.includes('AiWorkbenchBudgetStatusResponse'));
  const baseline = JSON.parse(readRepo('.quality/structure-baseline.json')) as {
    migrations: { count: number };
    tables: { fullChainCount: number };
    routes: {
      openapiPaths: number;
      openapiOperations: number;
      aiCapabilityOperations: string[];
      aiNonRouteCapabilityTools: string[];
    };
  };
  assert.equal(baseline.migrations.count, 24);
  assert.equal(baseline.tables.fullChainCount, 72);
  assert.equal(baseline.routes.openapiPaths, 229);
  assert.equal(baseline.routes.openapiOperations, 286);
  assert.equal(baseline.routes.aiCapabilityOperations.length, 55);
  assert.equal(baseline.routes.aiNonRouteCapabilityTools.length, 21);
  for (const tool of BUDGET_WRITE_TOOL_NAMES) {
    assert.ok(baseline.routes.aiNonRouteCapabilityTools.includes(tool));
  }
});

const PURE_R96_HASHES: Readonly<Record<string, string>> = Object.freeze({
  'src/modules/ai-workbench/tools/projection.ts':
    'e125a5388b1664d4739a955acb9bc9314e322a694f6638ac552adc6360f2b46c',
  // Phase 4 批 7：仅按 01 §4.6/§4.10 增加 hasExternalTools 提示注入与 source/preTruncated 可选接线；
  // 既有内置-only system 与信封逐字节不变（见 ai-workbench-external-mcp-safety 审计）。
  'src/modules/ai-workbench/runtime/prompts.ts':
    '442ba7ddc1996a7cea7019cbeeac41279cef6d972e6e27091f8d60cca4dea49f',
  // 4.39.0 遗留批次：仅 BUDGET_DEFAULTS / BUDGET_HARD_LIMITS 常量按 01 冻结口径调整；
  // RESERVED_ENVELOPE_KEYS / 信封 / 扫描 / 投影实现逐字节不变（安全终审复核项）。
  'src/modules/ai-workbench/runtime/constants.ts':
    '98034737c25b3527fc9207e02d55cd52f1a28d2096bdab434813a7b26cf0d010',
  'src/modules/ai-workbench/schema-rules.ts':
    'e9069be085ce584470b8fa02c0b0856adb2f6e25bae38cecd281d763a9ab55a5',
  'src/modules/ai-workbench/rules.ts':
    'b613170cccab52813b227979468a1d336d45b0f41517ffeec401d783efc1abba',
  'src/modules/ai-workbench/tools/validate.ts':
    'ecd14c8927026b5eef59c4866cc0e36dde8985a8839451ec4f92a8494c67e122',
  'src/shared/version-redaction.ts':
    '0d8ba395ff54da8175b3de2046696dd33b2c79a9055f1989b00c9cf735fd5493',
  'src/shared/version-redaction-text.ts':
    '4bb4fe49ed9be059286956e3dcab35341179220f73f5f3d2a9ba554f9c35353b',
  'src/shared/version-redaction-free.ts':
    '3bc23e31b36f1049c1475480f22d260e4567ead8eee361cbe36988976b3fc117',
  'src/shared/version-redaction-scan.ts':
    'f5435da9d7e77f7c4c1f7b1465c007ac38bdb8af4c830742b30fa1c921b5e732',
  'src/shared/version-redaction-url.ts':
    '1b11c7c0e473c74960baa2890656f2a53a750c456b891f46b51d1c8e63a55644',
  'src/shared/version-redaction-url-scan.ts':
    '1befcb9271c0b955f1dae738a7f9a490dd94b138d84281a3896fedbdffcf0200',
  'src/shared/version-redaction-current.ts':
    'c15b4ace9560c3db2f4234cc54420b3e154c5b2f82927fe07ec0a80726f10eb8',
  'src/shared/version-redaction-merge.ts':
    'f4808376cec8b3ca6643c9e869c80999f54f347b353b9676f1e8878b64763607',
  'src/shared/version-redaction-merge-text.ts':
    '90126cbbfc6694068bce0a07a421c83e16738a34869c5e7d84cf9bb4f35cdbab',
});

test('AC-18 ⑥：扫描器/投影/信封/规则/校验器文件零 diff；校验与 PAT 匹配逻辑未改', () => {
  for (const [rel, expected] of Object.entries(PURE_R96_HASHES)) {
    const hash = crypto
      .createHash('sha256')
      .update(fs.readFileSync(path.join(REPO_ROOT, rel)))
      .digest('hex');
    assert.equal(hash, expected, `${rel} 相对开工前已变化`);
  }
  const dispatcher = readRepo('src/modules/ai-workbench/tools/dispatcher.ts');
  const start = dispatcher.indexOf('function validateWriteArgs(');
  const end = dispatcher.indexOf('function checkWriteTopLevel(');
  const slice = dispatcher.slice(start, end);
  assert.ok(slice.length > 200);
  assert.equal(/budget/i.test(slice), false, '写校验函数未加入预算特判');
  assert.ok(slice.includes('缺少必填参数'));
  assert.ok(dispatcher.includes('import { createBudgetExecutors }'));
  const patPolicy = readRepo('src/modules/auth/pat/policy.ts');
  assert.ok(patPolicy.includes("'/api/v1/ai-workbench/forensics/ai-usage-analysis'"));
  const matchStart = patPolicy.indexOf('export function evaluatePatAccess');
  assert.ok(matchStart > 0);
  assert.equal(
    /budget|ai-usage-analysis/.test(patPolicy.slice(matchStart)),
    false,
    'PAT 匹配逻辑未改',
  );
});

test('AC-02 ⑦：伪造头 / 多余 query / 环境变量不改变异常阈值与行为', async (t) => {
  const saved = {
    max: process.env.SUBDECK_BUDGET_MAX_ANOMALIES,
    ratio: process.env.SUBDECK_BUDGET_RATIO,
    min: process.env.SUBDECK_BUDGET_MIN_REQUESTS,
  };
  process.env.SUBDECK_BUDGET_MAX_ANOMALIES = '1';
  process.env.SUBDECK_BUDGET_RATIO = '1';
  process.env.SUBDECK_BUDGET_MIN_REQUESTS = '1';
  t.after(() => {
    for (const [key, value] of [
      ['SUBDECK_BUDGET_MAX_ANOMALIES', saved.max],
      ['SUBDECK_BUDGET_RATIO', saved.ratio],
      ['SUBDECK_BUDGET_MIN_REQUESTS', saved.min],
    ] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const db = mkTempDb(t);
  seedSafetyData(db);
  const direct = runBudgetRead(db, 'detect_ai_spend_anomaly', { days: 30 }, () => NOW);
  assert.deepEqual(direct.thresholds, BUDGET_ANOMALY_THRESHOLDS);
  const pat = await createPatContext(t);
  seedSafetyData(pat.db as unknown as PlatformDatabase, NOW);
  const extra = await pat.request(
    'GET',
    '/api/v1/ai-workbench/forensics/ai-spend-anomaly?days=30&threshold=1&ratio=1&force=1',
  );
  assert.equal(extra.statusCode, 422, '多余 query 拒绝');
  const res = await pat.request('GET', '/api/v1/ai-workbench/forensics/ai-spend-anomaly?days=30', {
    headers: {
      'x-subdeck-budget-ratio': '1',
      'x-subdeck-budget-max-anomalies': '1',
      'x-subdeck-budget-force': '1',
    },
  });
  assert.equal(res.statusCode, 200, res.body);
  const body = res.json() as { data: Row };
  assert.deepEqual(body.data.thresholds, BUDGET_ANOMALY_THRESHOLDS);
  assert.ok((body.data.anomalies as Row[]).length <= 20);
});

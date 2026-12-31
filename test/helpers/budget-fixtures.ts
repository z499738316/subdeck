/*
 * AI 预算管家测试夹具（Phase 4 批 4，临时 DATA_DIR / 唯一 ASCII 前缀 aiwb-p4b4-）：
 * 只写临时库；不读取真实凭据；密钥行字段为合成占位值（提案 / 状态路径不解密）。
 */
import assert from 'node:assert/strict';
import type { PlatformDatabase } from '../../src/types/db.js';
import { AI_WORKBENCH_PROPOSAL_SCHEMAS } from '../../src/http/fastify/contracts/ai-workbench-proposals-contracts.js';
import { seedAggregate, seedResource } from './b3b-seed.ts';

export const BUDGET_PREFIX = 'aiwb-p4b4-';

let seq = 0;
function nextId(): number {
  seq += 1;
  return seq;
}

export function insertAiAggregate(
  db: PlatformDatabase,
  options: {
    name?: string;
    config?: Record<string, unknown>;
    enabled?: number;
    hidden?: number;
    expiresAt?: string | null;
    revision?: number;
  } = {},
): number {
  return seedAggregate(db, {
    slug: `${BUDGET_PREFIX}agg-${nextId()}`,
    name: options.name ?? `${BUDGET_PREFIX}聚合`,
    kind: 'ai',
    config: JSON.stringify(options.config ?? {}),
    enabled: options.enabled ?? 1,
    hidden: options.hidden ?? 0,
    expires_at: options.expiresAt ?? null,
    revision: options.revision ?? 1,
    access_token: null,
  });
}

export function insertAiModelResource(
  db: PlatformDatabase,
  options: {
    name?: string;
    models?: Array<Record<string, unknown>>;
    enabled?: number;
    aiModel?: string;
  } = {},
): number {
  const models = options.models ?? [
    {
      model: `${BUDGET_PREFIX}model`,
      mappings: [`${BUDGET_PREFIX}mapping`],
      type: 'chat',
      enabled: true,
    },
  ];
  return seedResource(db, {
    slug: `${BUDGET_PREFIX}res-${nextId()}`,
    name: options.name ?? `${BUDGET_PREFIX}模型资源`,
    kind: 'ai_model',
    content: '',
    enabled: options.enabled ?? 1,
    ai_protocol: 'openai',
    ai_base_url: 'https://upstream.invalid/v1',
    ai_model: options.aiModel ?? String(models[0]?.model ?? ''),
    ai_auth: 'bearer',
    ai_models: JSON.stringify(models),
    ai_endpoints: '[]',
  });
}

export function insertAccessKey(
  db: PlatformDatabase,
  aggregateId: number,
  options: {
    name?: string;
    enabled?: number;
    budgetJson?: string | null;
    quota?: {
      enabled: boolean;
      rpm?: number | null;
      tpm?: number | null;
      concurrency?: number | null;
    };
  } = {},
): number {
  const quota = options.quota ?? { enabled: false, rpm: null, tpm: null, concurrency: null };
  const result = db
    .prepare(
      `INSERT INTO aggregate_access_keys
        (aggregate_id, name, remark, key_cipher, key_hint, key_digest, enabled, is_legacy,
         last_used_at, request_count, quota_enabled, quota_rpm, quota_tpm, quota_concurrency,
         budget_json, created_at, updated_at)
       VALUES (?, ?, '', ?, ?, ?, ?, 0, NULL, 0, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      aggregateId,
      options.name ?? `${BUDGET_PREFIX}key-${nextId()}`,
      `cipher-placeholder-${nextId()}`,
      '****abcd',
      `digest-placeholder-${nextId()}`,
      options.enabled ?? 1,
      quota.enabled ? 1 : 0,
      quota.rpm ?? null,
      quota.tpm ?? null,
      quota.concurrency ?? null,
      options.budgetJson ?? null,
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:00.000Z',
    ) as { lastInsertRowid: number | bigint };
  return Number(result.lastInsertRowid);
}

export function seedUsageCounter(
  db: PlatformDatabase,
  input: {
    scopeType: 'aggregate' | 'model' | 'key' | 'workbench';
    scopeId: number;
    periodType: 'day' | 'month';
    periodKey: string;
    requests?: number;
    billableRequests?: number;
    tokensIn?: number;
    tokensOut?: number;
    cost?: number;
    costUnknown?: number;
    estimatedRequests?: number;
  },
): void {
  db.prepare(
    `INSERT INTO ai_usage_counters
      (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out, requests,
       billable_requests, cost, cost_unknown, characters, audio_seconds, images,
       video_seconds, estimated_requests, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, 0, ?, '2026-01-01T00:00:00.000Z')
     ON CONFLICT(scope_type, scope_id, period_type, period_key) DO UPDATE SET
       tokens_in = tokens_in + excluded.tokens_in,
       tokens_out = tokens_out + excluded.tokens_out,
       requests = requests + excluded.requests,
       billable_requests = billable_requests + excluded.billable_requests,
       cost = cost + excluded.cost,
       cost_unknown = cost_unknown + excluded.cost_unknown,
       estimated_requests = estimated_requests + excluded.estimated_requests`,
  ).run(
    input.scopeType,
    input.scopeId,
    input.periodType,
    input.periodKey,
    input.tokensIn ?? 0,
    input.tokensOut ?? 0,
    input.requests ?? 0,
    input.billableRequests ?? input.requests ?? 0,
    input.cost ?? 0,
    input.costUnknown ?? 0,
    input.estimatedRequests ?? 0,
  );
}

export function seedAiLog(
  db: PlatformDatabase,
  input: {
    createdAt: string;
    status?: number;
    durationMs?: number | null;
    detail?: Record<string, unknown>;
    targetType?: string;
    targetId?: number;
    model?: string;
    variant?: string;
    kind?: string;
  },
): void {
  db.prepare(
    `INSERT INTO access_logs
      (created_at, kind, target_type, target_id, method, path, status, duration_ms, model, variant, detail)
     VALUES (?, ?, ?, ?, 'POST', '/ai/placeholder/v1/chat/completions', ?, ?, ?, ?, ?)`,
  ).run(
    input.createdAt,
    input.kind ?? 'ai',
    input.targetType ?? 'aggregate',
    input.targetId ?? null,
    input.status ?? 200,
    input.durationMs ?? null,
    input.model ?? 'fixture-model',
    input.variant ?? '/v1/chat/completions',
    JSON.stringify(input.detail ?? {}),
  );
}

export function setAgentBudgetPolicy(db: PlatformDatabase, agentId: number, policy: unknown): void {
  db.prepare('UPDATE ai_workbench_agents SET budget_policy = ? WHERE id = ?').run(
    typeof policy === 'string' ? policy : JSON.stringify(policy),
    agentId,
  );
}

export function agentIdByName(db: PlatformDatabase, name: string): number {
  const row = db.prepare('SELECT id FROM ai_workbench_agents WHERE name = ?').get(name) as
    { id: number } | undefined;
  if (!row) throw new Error(`未找到角色：${name}`);
  return Number(row.id);
}

/* ------------------- 提案响应 schema / diff 深度锁定（返工 M-1） ------------------- */

type SchemaRow = Record<string, unknown>;

function schemaTypeAllows(type: string, value: unknown): boolean {
  if (type === 'null') return value === null;
  if (type === 'array') return Array.isArray(value);
  if (type === 'object')
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'string') return typeof value === 'string';
  if (type === 'boolean') return typeof value === 'boolean';
  return true;
}

function schemaAllowsObject(schema: SchemaRow, value: SchemaRow): boolean {
  const required = Array.isArray(schema.required) ? (schema.required as unknown[]) : [];
  for (const key of required) if (!(String(key) in value)) return false;
  const keys = Object.keys(value);
  if (typeof schema.maxProperties === 'number' && keys.length > schema.maxProperties) return false;
  const props = (schema.properties ?? {}) as SchemaRow;
  for (const [key, item] of Object.entries(value)) {
    const sub = props[key] ?? schema.additionalProperties;
    if (sub === false) return false;
    if (typeof sub === 'object' && !proposalSchemaAllows(sub as SchemaRow, item)) return false;
  }
  return true;
}

function schemaAllowsArray(schema: SchemaRow, value: unknown[]): boolean {
  if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return false;
  if (typeof schema.items !== 'object' || schema.items === null) return true;
  return value.every((item) => proposalSchemaAllows(schema.items as SchemaRow, item));
}

export function proposalSchemaAllows(schema: unknown, value: unknown): boolean {
  if (!schema || typeof schema !== 'object') return true;
  const node = schema as SchemaRow;
  if (
    Array.isArray(node.anyOf) &&
    !(node.anyOf as unknown[]).some((sub) => proposalSchemaAllows(sub, value))
  )
    return false;
  if (Array.isArray(node.enum) && !(node.enum as unknown[]).includes(value)) return false;
  const rawTypes =
    node.type === undefined ? [] : Array.isArray(node.type) ? node.type : [node.type];
  const types = rawTypes as unknown[];
  if (types.length && !types.some((type) => schemaTypeAllows(String(type), value))) return false;
  const typeSet = new Set(types.map(String));
  const objectConstrained =
    typeSet.has('object') ||
    (typeSet.size === 0 &&
      (node.properties !== undefined || node.additionalProperties !== undefined));
  const arrayConstrained = typeSet.has('array') || (typeSet.size === 0 && node.items !== undefined);
  if (Array.isArray(value) && arrayConstrained) return schemaAllowsArray(node, value);
  if (value !== null && typeof value === 'object' && objectConstrained)
    return schemaAllowsObject(node, value as SchemaRow);
  return true;
}

export function assertProposalResponseSchema(body: unknown): void {
  const schema = AI_WORKBENCH_PROPOSAL_SCHEMAS.AiWorkbenchProposalResponse;
  assert.equal(proposalSchemaAllows(schema, body), true, '提案详情响应须符合提案契约 schema');
}

export function assertProposalListSchema(body: unknown): void {
  const schema = AI_WORKBENCH_PROPOSAL_SCHEMAS.AiWorkbenchProposalListResponse;
  assert.equal(proposalSchemaAllows(schema, body), true, '提案列表响应须符合提案契约 schema');
}

function isScalarValue(value: unknown): boolean {
  return value === null || ['string', 'number', 'boolean'].includes(typeof value);
}

function assertRecordValue(value: unknown, pathText: string): void {
  if (isScalarValue(value)) return;
  if (Array.isArray(value)) {
    for (const item of value) assertNestedValue(item, pathText);
    return;
  }
  assert.ok(value && typeof value === 'object', `${pathText} 需为标量/数组/对象`);
  for (const [key, item] of Object.entries(value as SchemaRow))
    assertNestedValue(item, `${pathText}.${key}`);
}

function assertNestedValue(value: unknown, pathText: string): void {
  if (isScalarValue(value)) return;
  if (Array.isArray(value)) {
    for (const item of value) assert.ok(isScalarValue(item), `${pathText} 数组叶须标量`);
    return;
  }
  assert.ok(value && typeof value === 'object', `${pathText} 需为嵌套值`);
  for (const [key, item] of Object.entries(value as SchemaRow))
    assert.ok(isScalarValue(item), `${pathText}.${key} 须标量`);
}

/** 提案 diff 严格锁定在契约三层载体（RECORD→NESTED→SCALAR），禁止 changed 内出现对象值。 */
export function assertProposalDiffDepth(diff: unknown): void {
  assert.ok(diff && typeof diff === 'object' && !Array.isArray(diff), 'diff 须为对象');
  const record = diff as SchemaRow;
  assert.ok(Object.keys(record).length <= 8, 'diff 顶层键数 ≤8');
  for (const [key, value] of Object.entries(record)) {
    if (['before', 'after', 'willCreate', 'willDelete'].includes(key)) {
      assert.ok(value && typeof value === 'object' && !Array.isArray(value), `${key} 须为对象`);
      assert.ok(Object.keys(value as SchemaRow).length <= 64, `${key} 键数 ≤64`);
      for (const [field, item] of Object.entries(value as SchemaRow))
        assertRecordValue(item, `${key}.${field}`);
      continue;
    }
    assertRecordValue(value, key);
    if (key === 'changed' && Array.isArray(value)) {
      for (const item of value) {
        assert.ok(item && typeof item === 'object' && !Array.isArray(item), 'changed 项须为对象');
        for (const [field, leaf] of Object.entries(item as SchemaRow))
          assert.ok(isScalarValue(leaf), `changed.${field} 不得为对象值`);
      }
    }
  }
}

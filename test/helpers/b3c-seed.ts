/* B3c 测试种子：资源/聚合/用量计数/密钥（临时库，不碰生产数据）。 */
import { createB3bCrypto } from '../../src/modules/b3b/crypto.js';
import type { B3bCrypto } from '../../src/modules/b3b/crypto.js';

/** 夹具只用到 prepare().run()，以结构类型避开对 node:sqlite 具体类的依赖。 */
type SeedStatement = {
  run(...params: unknown[]): { lastInsertRowid: number | bigint };
};

type SeedDatabase = {
  prepare(sql: string): SeedStatement;
};

type SeedResourceOptions = {
  slug?: string;
  name?: string;
  kind?: string;
  content?: string;
  enabled?: number | boolean;
  created_at?: string;
  updated_at?: string;
  source_url?: string;
  ai_protocol?: string;
  ai_base_url?: string;
  ai_model?: string;
  ai_model_type?: string;
  ai_models?: string;
  ai_budget?: string;
  ai_auth?: string;
  [key: string]: unknown;
};

type BookSource = {
  bookSourceName: string;
  bookSourceUrl: string;
  [key: string]: unknown;
};

type SeedBookSourceOptions = {
  name?: string;
  sources?: unknown[];
  enabled?: number | boolean;
};

type SeedTvboxOptions = {
  name?: string;
  config?: Record<string, unknown>;
  enabled?: number | boolean;
};

type AiModelEntry = {
  model: string;
  mappings?: string[];
  enabled?: boolean;
  [key: string]: unknown;
};

type SeedAiModelOptions = {
  name?: string;
  baseUrl?: string;
  models?: AiModelEntry[];
  budget?: Record<string, unknown> | null;
};

type SeedAggregateOptions = {
  name?: string;
  kind?: string;
  config?: Record<string, unknown>;
};

type UsageValues = {
  tokensIn?: number;
  tokensOut?: number;
  requests?: number;
  billableRequests?: number;
  cost?: number;
  costUnknown?: number;
};

type SeedUsageCounterOptions = {
  scopeType?: string;
  scopeId: number;
  periodType?: string;
  periodKey: string | number;
  values?: UsageValues;
};

export function insertResource(db: SeedDatabase, overrides: SeedResourceOptions = {}): number {
  const now = new Date().toISOString();
  const value = {
    slug: `r-${Math.random().toString(36).slice(2, 10)}`,
    name: '资源',
    kind: 'legado_book_source',
    content: '[]',
    enabled: 1,
    created_at: now,
    updated_at: now,
    ...overrides,
  };
  const info = db
    .prepare(
      `INSERT INTO resources
        (slug, name, kind, content, enabled, created_at, updated_at, source_url,
         ai_protocol, ai_base_url, ai_model, ai_model_type, ai_models, ai_budget, ai_auth)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      value.slug,
      value.name,
      value.kind,
      value.content,
      value.enabled,
      value.created_at,
      value.updated_at,
      value.source_url || '',
      value.ai_protocol || '',
      value.ai_base_url || '',
      value.ai_model || '',
      value.ai_model_type || '',
      value.ai_models || '[]',
      value.ai_budget || '',
      value.ai_auth || '',
    );
  return Number(info.lastInsertRowid);
}

export function seedBookSourceResource(
  db: SeedDatabase,
  { name = '书源合集', sources = [], enabled = true }: SeedBookSourceOptions = {},
): number {
  return insertResource(db, {
    name,
    kind: 'legado_book_source',
    enabled: enabled ? 1 : 0,
    content: JSON.stringify(sources),
  });
}

export function bookSource(
  name: string,
  url: string,
  extra: Record<string, unknown> = {},
): BookSource {
  return { bookSourceName: name, bookSourceUrl: url, ...extra };
}

export function seedTvboxResource(
  db: SeedDatabase,
  { name = 'TVBox 合集', config = {}, enabled = true }: SeedTvboxOptions = {},
): number {
  return insertResource(db, {
    name,
    kind: 'tvbox_json',
    enabled: enabled ? 1 : 0,
    content: JSON.stringify(config),
  });
}

export function seedAiModel(
  db: SeedDatabase,
  {
    name = 'AI 模型',
    baseUrl = 'http://127.0.0.1:1',
    models = [],
    budget = null,
  }: SeedAiModelOptions = {},
): number {
  const aiModels = models.length ? models : [{ model: 'm', mappings: ['m'], enabled: true }];
  return insertResource(db, {
    name,
    kind: 'ai_model',
    content: '{}',
    ai_protocol: 'openai',
    ai_base_url: baseUrl,
    ai_model: aiModels[0].model,
    ai_model_type: 'chat',
    ai_models: JSON.stringify(aiModels),
    ai_budget: budget ? JSON.stringify(budget) : '',
  });
}

export function seedAiKey(
  db: SeedDatabase,
  crypto: B3bCrypto,
  resourceId: number,
  key = 'sk-test-secret-key-value',
): string {
  const cipher = crypto.encryptSecret(key);
  db.prepare(
    `INSERT INTO ai_upstream_keys
      (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
     VALUES (?, '密钥 1', ?, 'sk-test', 1, 10, 0, ?)`,
  ).run(Number(resourceId), cipher, new Date().toISOString());
  return key;
}

export function cryptoFor(dir: string): B3bCrypto {
  return createB3bCrypto(`${dir}/secret.key`);
}

export function seedAggregate(
  db: SeedDatabase,
  { name = 'AI 聚合', kind = 'ai', config = {} }: SeedAggregateOptions = {},
): number {
  const now = new Date().toISOString();
  const info = db
    .prepare(
      `INSERT INTO aggregates (slug, name, collection, kind, config, created_at, updated_at)
       VALUES (?, ?, 'x', ?, ?, ?, ?)`,
    )
    .run(
      `agg-${Math.random().toString(36).slice(2, 10)}`,
      name,
      kind,
      JSON.stringify(config),
      now,
      now,
    );
  return Number(info.lastInsertRowid);
}

export function seedUsageCounter(
  db: SeedDatabase,
  {
    scopeType = 'aggregate',
    scopeId,
    periodType = 'day',
    periodKey,
    values = {},
  }: SeedUsageCounterOptions,
): void {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO ai_usage_counters
      (scope_type, scope_id, period_type, period_key, tokens_in, tokens_out, requests,
       billable_requests, cost, cost_unknown, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    scopeType,
    Number(scopeId),
    periodType,
    String(periodKey),
    Number(values.tokensIn) || 0,
    Number(values.tokensOut) || 0,
    Number(values.requests) || 0,
    Number(values.billableRequests) || 0,
    Number(values.cost) || 0,
    Number(values.costUnknown) || 0,
    now,
  );
}

export function seedSubscriptionState(
  db: SeedDatabase,
  name: string,
  enabled: number | boolean = true,
): void {
  db.prepare(
    `INSERT INTO subscription_states (name, enabled, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run(String(name), enabled ? 1 : 0, new Date().toISOString());
}

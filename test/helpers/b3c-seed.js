/* B3c 测试种子：资源/聚合/用量计数/密钥（临时库，不碰生产数据）。 */
import { createB3bCrypto } from '../../src/modules/b3b/crypto.js';

export function insertResource(db, overrides = {}) {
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
  db,
  { name = '书源合集', sources = [], enabled = true } = {},
) {
  return insertResource(db, {
    name,
    kind: 'legado_book_source',
    enabled: enabled ? 1 : 0,
    content: JSON.stringify(sources),
  });
}

export function bookSource(name, url, extra = {}) {
  return { bookSourceName: name, bookSourceUrl: url, ...extra };
}

export function seedTvboxResource(db, { name = 'TVBox 合集', config = {}, enabled = true } = {}) {
  return insertResource(db, {
    name,
    kind: 'tvbox_json',
    enabled: enabled ? 1 : 0,
    content: JSON.stringify(config),
  });
}

export function seedAiModel(
  db,
  { name = 'AI 模型', baseUrl = 'http://127.0.0.1:1', models = [], budget = null } = {},
) {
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

export function seedAiKey(db, crypto, resourceId, key = 'sk-test-secret-key-value') {
  const cipher = crypto.encryptSecret(key);
  db.prepare(
    `INSERT INTO ai_upstream_keys
      (resource_id, name, key_cipher, key_prefix, enabled, weight, sort, created_at)
     VALUES (?, '密钥 1', ?, 'sk-test', 1, 10, 0, ?)`,
  ).run(Number(resourceId), cipher, new Date().toISOString());
  return key;
}

export function cryptoFor(dir) {
  return createB3bCrypto(`${dir}/secret.key`);
}

export function seedAggregate(db, { name = 'AI 聚合', kind = 'ai', config = {} } = {}) {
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
  db,
  { scopeType = 'aggregate', scopeId, periodType = 'day', periodKey, values = {} },
) {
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

export function seedSubscriptionState(db, name, enabled = true) {
  db.prepare(
    `INSERT INTO subscription_states (name, enabled, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(name) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at`,
  ).run(String(name), enabled ? 1 : 0, new Date().toISOString());
}

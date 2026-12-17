/*
 * AC-09/10：采样列表筛选/分页/详情/清空（Cookie 会话）与审计。
 */
import assert from 'node:assert/strict';
import type { Database } from 'node:sqlite';
import test from 'node:test';
import { createPatContext } from './helpers/pat-app.ts';

interface SampleOverride {
  createdAt?: string;
  requestId?: string;
  aggregateName?: string;
  model?: string;
  clientStatus?: number;
  errorCategory?: string;
  inputTokens?: number;
  outputTokens?: number;
  stopReason?: string;
}

function insertSample(db: Database, overrides: SampleOverride = {}) {
  const row = {
    createdAt: new Date().toISOString(),
    requestId: 'req-1',
    aggregateName: '聚合 A',
    model: 'model-a',
    clientStatus: 200,
    errorCategory: 'none',
    ...overrides,
  };
  const result = db
    .prepare(
      `INSERT INTO ai_request_samples
       (created_at, request_id, aggregate_name, client_model, endpoint_type, protocol,
        client_status, upstream_status, error_category, input_tokens, output_tokens, stop_reason)
     VALUES (?, ?, ?, ?, 'chat', 'openai', ?, 200, ?, ?, ?, ?)`,
    )
    .run(
      row.createdAt,
      row.requestId,
      row.aggregateName,
      row.model,
      row.clientStatus,
      row.errorCategory,
      overrides.inputTokens ?? 10,
      overrides.outputTokens ?? 5,
      overrides.stopReason ?? 'stop',
    );
  return Number(result.lastInsertRowid);
}

function seedMany(db: Database, count = 120) {
  const base = Date.now();
  db.exec('BEGIN');
  for (let index = 0; index < count; index += 1) {
    const status = index % 10 === 0 ? 499 : index % 7 === 0 ? 502 : 200;
    insertSample(db, {
      createdAt: new Date(base - index * 60_000).toISOString(),
      requestId: `req-${index}`,
      aggregateName: index % 2 === 0 ? '聚合 A' : '聚合 B',
      model: index % 3 === 0 ? 'model-b' : 'model-a',
      clientStatus: status,
      errorCategory:
        status === 499 ? 'client_abort' : status === 502 ? 'upstream_unavailable' : 'none',
    });
  }
  db.exec('COMMIT');
}

test('列表：时间倒序、50/页、分页与 meta/facets', async (t) => {
  const ctx = await createPatContext(t);
  seedMany(ctx.db);
  const first = await ctx.request('GET', '/api/v1/ai/sampling/samples');
  assert.equal(first.statusCode, 200, first.body);
  const body = JSON.parse(first.body);
  assert.equal(body.data.length, 50);
  assert.equal(body.pagination.total, 120);
  assert.equal(body.pagination.page, 1);
  assert.equal(body.pagination.pageSize, 50);
  assert.equal(body.pagination.totalPages, 3);
  assert.equal(body.meta.total, 120);
  assert.ok(body.meta.earliest);
  assert.equal(body.meta.retentionHours, 24);
  assert.equal(body.meta.maxTotal, 20_000);
  assert.deepEqual([...body.meta.facets.aggregates].sort(), ['聚合 A', '聚合 B']);
  assert.deepEqual([...body.meta.facets.models].sort(), ['model-a', 'model-b']);
  const times = body.data.map((item: { createdAt: string }) => item.createdAt);
  assert.deepEqual(times, [...times].sort().reverse());
  const second = await ctx.request('GET', '/api/v1/ai/sampling/samples?page=2');
  assert.equal(JSON.parse(second.body).data.length, 50);
  assert.notEqual(JSON.parse(second.body).data[0].id, body.data[0].id);
  for (const key of [
    'requestId',
    'aggregateName',
    'resourceName',
    'clientModel',
    'upstreamModel',
    'protocol',
    'endpointType',
    'isStream',
    'candidateIndex',
    'attempts',
    'upstreamStatus',
    'clientStatus',
    'responseType',
    'usageSource',
    'firstByteMs',
    'durationMs',
    'inputTokens',
    'outputTokens',
    'cacheReadTokens',
    'cacheWriteTokens',
    'messageCount',
    'hasSystem',
    'toolCount',
    'maxTokens',
    'stopReason',
    'errorCategory',
    'upstreamErrorStatus',
    'streamError',
    'abortStage',
  ]) {
    assert.equal(Object.hasOwn(body.data[0], key), true, `缺少字段 ${key}`);
  }
});

test('筛选：时间/聚合/模型/结果/错误类别/request_id 精确与组合', async (t) => {
  const ctx = await createPatContext(t);
  seedMany(ctx.db);
  insertSample(ctx.db, {
    createdAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
    requestId: 'old-1',
    aggregateName: '旧聚合',
    model: 'old-model',
    clientStatus: 200,
  });
  const list = async (query: string) => {
    const res = await ctx.request('GET', `/api/v1/ai/sampling/samples?${query}`);
    assert.equal(res.statusCode, 200, res.body);
    return JSON.parse(res.body);
  };
  assert.equal((await list('range=1h')).pagination.total, 60);
  assert.equal((await list('aggregate=' + encodeURIComponent('聚合 A'))).pagination.total, 60);
  assert.equal((await list('model=model-b')).pagination.total, 40);
  assert.equal((await list('result=aborted')).pagination.total, 12);
  assert.equal((await list('result=failed')).pagination.total, 16);
  assert.equal((await list('errorCategory=client_abort')).pagination.total, 12);
  const exact = await list('q=req-1');
  assert.equal(exact.pagination.total, 1, 'req-1 不得匹配 req-10');
  assert.equal(exact.data[0].requestId, 'req-1');
  const combo = await list(
    `aggregate=${encodeURIComponent('聚合 A')}&model=model-a&result=success`,
  );
  assert.ok(combo.pagination.total > 0);
  assert.equal(
    combo.data.every(
      (item: { aggregateName: string; clientModel: string; clientStatus: number }) =>
        item.aggregateName === '聚合 A' &&
        item.clientModel === 'model-a' &&
        item.clientStatus >= 200 &&
        item.clientStatus < 400,
    ),
    true,
  );
  const empty = await list('q=missing-request');
  assert.equal(empty.pagination.total, 0);
  assert.deepEqual(empty.data, []);
  const bad = await ctx.request('GET', '/api/v1/ai/sampling/samples?unknown=1');
  assert.equal(bad.statusCode, 422);
});

test('详情：白名单字段；不存在 404；非法 id 422', async (t) => {
  const ctx = await createPatContext(t);
  insertSample(ctx.db, { requestId: 'req-detail' });
  const id = ctx.db.prepare('SELECT id FROM ai_request_samples ORDER BY id DESC LIMIT 1').get().id;
  const detail = await ctx.request('GET', `/api/v1/ai/sampling/samples/${id}`);
  assert.equal(detail.statusCode, 200, detail.body);
  const data = JSON.parse(detail.body).data;
  assert.equal(data.requestId, 'req-detail');
  assert.equal(data.clientStatus, 200);
  assert.equal(Object.hasOwn(data, 'body'), false);
  assert.equal(Object.hasOwn(data, 'detail'), false);
  const missing = await ctx.request('GET', '/api/v1/ai/sampling/samples/999999');
  assert.equal(missing.statusCode, 404);
  const invalid = await ctx.request('GET', '/api/v1/ai/sampling/samples/abc');
  assert.equal(invalid.statusCode, 422);
});

test('B5 保留期过滤：过期样本列表/汇总/facets/详情不可见，调大/调小即时生效', async (t) => {
  const ctx = await createPatContext(t);
  const now = Date.now();
  const oldCreatedAt = new Date(now - 25 * 3_600_000).toISOString();
  const recentCreatedAt = new Date(now - 60_000).toISOString();
  const oldId = insertSample(ctx.db, {
    createdAt: oldCreatedAt,
    requestId: 'expired-detail',
    aggregateName: '旧聚合X',
    model: '旧模型X',
  });
  const recentId = insertSample(ctx.db, {
    createdAt: recentCreatedAt,
    requestId: 'recent-detail',
    aggregateName: '新聚合Y',
    model: '新模型Y',
  });
  const list = async () => {
    const res = await ctx.request('GET', '/api/v1/ai/sampling/samples');
    assert.equal(res.statusCode, 200, res.body);
    return JSON.parse(res.body);
  };
  const first = await list();
  assert.equal(first.pagination.total, 1);
  assert.equal(first.data[0].id, recentId);
  assert.equal(first.meta.total, 1);
  assert.equal(first.meta.earliest, recentCreatedAt);
  assert.deepEqual(first.meta.facets, { aggregates: ['新聚合Y'], models: ['新模型Y'] });
  assert.equal((await ctx.request('GET', `/api/v1/ai/sampling/samples/${oldId}`)).statusCode, 404);
  assert.equal(
    (await ctx.request('GET', `/api/v1/ai/sampling/samples/${recentId}`)).statusCode,
    200,
  );

  const widened = await ctx.request('PUT', '/api/v1/ai/sampling/config', {
    body: { enabled: false, ratioPercent: 10, maxPerHour: 100, retentionHours: 72 },
  });
  assert.equal(widened.statusCode, 200, widened.body);
  const second = await list();
  assert.equal(second.pagination.total, 2);
  assert.equal(second.meta.total, 2);
  assert.equal(second.meta.earliest, oldCreatedAt);
  assert.deepEqual([...second.meta.facets.aggregates].sort(), ['新聚合Y', '旧聚合X']);
  assert.equal((await ctx.request('GET', `/api/v1/ai/sampling/samples/${oldId}`)).statusCode, 200);

  const narrowed = await ctx.request('PUT', '/api/v1/ai/sampling/config', {
    body: { enabled: false, ratioPercent: 10, maxPerHour: 100, retentionHours: 1 },
  });
  assert.equal(narrowed.statusCode, 200, narrowed.body);
  const third = await list();
  assert.equal(third.pagination.total, 1);
  assert.equal(third.data[0].id, recentId);
  assert.deepEqual(third.meta.facets, { aggregates: ['新聚合Y'], models: ['新模型Y'] });
  assert.equal((await ctx.request('GET', `/api/v1/ai/sampling/samples/${oldId}`)).statusCode, 404);
});

test('清空：只删采样表、写审计行数、可继续采样', async (t) => {
  const ctx = await createPatContext(t);
  seedMany(ctx.db, 12);
  ctx.db
    .prepare(
      `INSERT INTO ai_usage_counters
         (scope_type, scope_id, period_type, period_key, tokens_in, updated_at)
       VALUES ('aggregate', 1, 'day', '2026-12-08', 42, ?)`,
    )
    .run(new Date().toISOString());
  ctx.db
    .prepare(
      `INSERT INTO access_logs
       (created_at, kind, target_type, target_name, slug, variant, method, path, status,
        bytes, duration_ms, ip, user_agent, detail, model, upstream_model, input_tokens,
        output_tokens, is_stream, first_byte_ms, request_id)
     VALUES (?, 'ai', 'aggregate', 'A', 's', '/v1/chat/completions', 'POST',
             '/v1/chat/completions', 200, 1, 1, '127.0.0.1', 'UA', '{}', 'm', 'm', 1, 1, 0, 1, 'r')`,
    )
    .run(new Date().toISOString());
  const res = await ctx.request('POST', '/api/v1/ai/sampling/clear', { body: {} });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(JSON.parse(res.body).data.deleted, 12);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples').get().n, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM access_logs').get().n, 1);
  assert.equal(
    Number(ctx.db.prepare('SELECT tokens_in FROM ai_usage_counters').get().tokens_in),
    42,
  );
  const audit = ctx.db
    .prepare(
      "SELECT detail FROM audit_logs WHERE action = 'ai_sampling.clear' ORDER BY id DESC LIMIT 1",
    )
    .get() as { detail: string };
  assert.deepEqual(JSON.parse(audit.detail), { deleted: 12 });
  insertSample(ctx.db, { requestId: 'after-clear' });
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples').get().n, 1);
});

/*
 * AC-14：访问日志归因查询 API、列表新筛选、列表剥离轨迹与保留期生命周期。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeAttribution } from '../src/shared/ai/attribution-codec.js';
import type {
  AttributionAttempt,
  AttributionCandidate,
  AttributionFinal,
  AttributionTrace,
} from '../src/shared/ai/attribution.js';
import { createLogQueryService } from '../src/modules/logs/queries/service.js';
import { runLogRetention } from '../src/modules/b6a/tasks.js';
import { closeB3b, createB3bApp, json } from './helpers/b3b-app.ts';
import { createPatContext, patAuth } from './helpers/pat-app.ts';

const DAY = 24 * 60 * 60 * 1000;
const SENTINEL = 'TRAJECTORY_ONLY_SENTINEL';

type ExecStatement = {
  run(...params: unknown[]): { lastInsertRowid: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
};
type ExecDb = { prepare(sql: string): ExecStatement };

type TraceOptions = {
  retryCount?: number;
  failoverCount?: number;
  errorCategory?: string;
  truncated?: boolean;
  candidatesTotal?: number;
  attemptsTotal?: number;
  candidates?: AttributionCandidate[];
  attempts?: AttributionAttempt[];
  final?: Partial<AttributionFinal>;
};

function candidate(overrides: Partial<AttributionCandidate> = {}): AttributionCandidate {
  return {
    index: 1,
    resourceId: 101,
    resourceName: '资源A',
    resourceSlug: 'res-a',
    model: 'client-model',
    upstreamModel: 'up-a',
    modelType: 'chat',
    targetType: 'chat',
    mode: 'primary_backup',
    priority: 1,
    weight: 10,
    attempted: true,
    skipReason: '',
    attemptIndexes: [1],
    ...overrides,
  };
}

function attempt(overrides: Partial<AttributionAttempt> = {}): AttributionAttempt {
  return {
    index: 1,
    candidateIndex: 1,
    resourceId: 101,
    resourceName: '资源A',
    resourceSlug: 'res-a',
    model: 'client-model',
    upstreamModel: 'up-a',
    endpointType: 'anthropic',
    protocol: 'anthropic',
    upstreamKeyOrdinal: 1,
    upstreamKeyId: 11,
    upstreamKeyName: '上游一',
    upstreamKeyPrefix: 'sk-a****wxyz',
    upstreamStatus: 429,
    errorCategory: 'upstream_rate_limited',
    durationMs: 80,
    retry: false,
    failover: false,
    result: 'failed',
    streamError: false,
    ...overrides,
  };
}

function defaultCandidates(): AttributionCandidate[] {
  return [
    candidate(),
    candidate({
      index: 2,
      resourceId: 102,
      resourceName: SENTINEL,
      resourceSlug: 'res-b',
      upstreamModel: 'up-b',
      attempted: false,
      skipReason: 'cooldown',
      attemptIndexes: [],
    }),
  ];
}

function defaultAttempts(): AttributionAttempt[] {
  return [
    attempt(),
    attempt({
      index: 2,
      upstreamKeyOrdinal: 2,
      upstreamKeyId: 12,
      upstreamKeyName: '上游二',
      upstreamKeyPrefix: 'sk-b****0002',
      upstreamStatus: 502,
      errorCategory: 'upstream_unavailable',
      durationMs: 40,
      retry: true,
      result: 'failed',
    }),
  ];
}

function makeFinal(
  options: TraceOptions,
  errorCategory: string,
  counts: {
    candidatesTotal: number;
    attemptsTotal: number;
    retryCount: number;
    failoverCount: number;
    truncated: boolean;
  },
): AttributionFinal {
  return {
    clientStatus: 502,
    errorCategory,
    finalCandidateIndex: 1,
    finalAttemptIndex: 2,
    finalResourceId: 101,
    finalResourceName: '资源A',
    finalResourceSlug: 'res-a',
    finalModel: 'client-model',
    finalUpstreamModel: 'up-a',
    finalEndpointType: 'anthropic',
    finalUpstreamKeyOrdinal: 2,
    finalUpstreamKeyId: 12,
    finalUpstreamKeyName: '上游二',
    finalUpstreamKeyPrefix: 'sk-b****0002',
    candidatesTotal: counts.candidatesTotal,
    attemptsTotal: counts.attemptsTotal,
    retryCount: counts.retryCount,
    failoverCount: counts.failoverCount,
    truncated: counts.truncated,
    streamError: false,
    abortStage: '',
    responseType: 'json',
    ...options.final,
  };
}

function makeTrace(options: TraceOptions = {}): AttributionTrace {
  const errorCategory = options.errorCategory ?? 'upstream_unavailable';
  const counts = {
    candidatesTotal: options.candidatesTotal ?? 2,
    attemptsTotal: options.attemptsTotal ?? 2,
    retryCount: options.retryCount ?? 1,
    failoverCount: options.failoverCount ?? 1,
    truncated: options.truncated ?? false,
  };
  return {
    version: 1,
    ...counts,
    errorCategory,
    candidates: options.candidates ?? defaultCandidates(),
    attempts: options.attempts ?? defaultAttempts(),
    final: makeFinal(options, errorCategory, counts),
  };
}

function compact(options: TraceOptions = {}): Record<string, unknown> {
  return encodeAttribution(makeTrace(options));
}

type LogInput = {
  created_at?: string;
  kind?: string;
  target_id?: number | null;
  target_name?: string;
  slug?: string;
  variant?: string;
  method?: string;
  path?: string;
  status?: number;
  model?: string;
  upstream_model?: string;
  input_tokens?: number;
  output_tokens?: number;
  is_stream?: number;
  duration_ms?: number;
  detail?: Record<string, unknown> | string;
  request_id?: string;
};

function insertLog(db: ExecDb, row: LogInput = {}): number {
  const detail = typeof row.detail === 'string' ? row.detail : JSON.stringify(row.detail || {});
  const info = db
    .prepare(
      `INSERT INTO access_logs
         (created_at, kind, target_type, target_id, target_name, slug, variant, method, path,
          status, bytes, duration_ms, ip, user_agent, detail, model, upstream_model,
          input_tokens, output_tokens, is_stream, first_byte_ms, request_id)
       VALUES (?, ?, 'aggregate', ?, ?, ?, ?, ?, ?, ?, 10, ?, '127.0.0.1', 'test', ?, ?, ?, ?, ?, ?, 10, ?)`,
    )
    .run(
      row.created_at || new Date().toISOString(),
      row.kind || 'ai',
      row.target_id === undefined ? 1 : row.target_id,
      row.target_name || '归因聚合',
      row.slug || 'attr-agg',
      row.variant || '/v1/messages',
      row.method || 'POST',
      row.path || '/ai/attr-agg/v1/messages',
      row.status === undefined ? 200 : row.status,
      row.duration_ms === undefined ? 25 : row.duration_ms,
      detail,
      row.model || 'mapped-model',
      row.upstream_model || 'up-model',
      row.input_tokens || 0,
      row.output_tokens || 0,
      row.is_stream || 0,
      row.request_id || 'req-attr',
    );
  return Number(info.lastInsertRowid);
}

function auditCount(db: ExecDb): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get() as { n: number };
  return Number(row.n);
}

type AttrCtx = Awaited<ReturnType<typeof createB3bApp>>;

function seedTracedRow(ctx: AttrCtx) {
  const trace = compact({
    truncated: true,
    candidatesTotal: 51,
    attemptsTotal: 21,
    retryCount: 1,
    failoverCount: 1,
    errorCategory: 'upstream_unavailable',
  });
  const created = new Date().toISOString();
  const id = insertLog(ctx.db, {
    created_at: created,
    target_id: 9,
    target_name: '归因聚合',
    slug: 'attr-agg',
    path: '/ai/attr-agg/v1/messages',
    variant: '/v1/messages',
    status: 502,
    duration_ms: 120,
    input_tokens: 100,
    output_tokens: 50,
    is_stream: 1,
    request_id: 'req-attr-1',
    detail: {
      client_model: 'client-model',
      protocol: 'anthropic',
      access_key_id: 7,
      access_key_name: '手机',
      access_key_mask: '****wxyz',
      cache: { read_tokens: 12, creation_tokens: 5 },
      cost: 0.25,
      cost_unknown: false,
      error: { type: 'upstream_error', code: 502, status_code: 502 },
      attribution: trace,
      body: 'SECRET_BODY_SENTINEL',
      headers: { authorization: 'Bearer SECRET_HEADER_SENTINEL' },
      url: 'https://secret.example.test/p?token=SECRET_URL_SENTINEL',
      raw_upstream: 'SECRET_UPSTREAM_SENTINEL',
    },
  });
  return { id, created };
}

type TracedResponseBody = {
  available: boolean;
  reason: string;
  truncated: boolean;
  candidatesTotal: number;
  attemptsTotal: number;
  candidates: Array<{ resourceName: string }>;
  attempts: Array<{ retry: boolean; upstreamStatus: number; upstreamKeyPrefix: string }>;
  final: {
    errorCategory: string;
    finalUpstreamKeyId: number | null;
    finalUpstreamKeyPrefix: string;
    responseType: string;
    retryCount: number;
    failoverCount: number;
  };
  request: Record<string, unknown>;
};

type LegacyResponseBody = {
  available: boolean;
  reason: string;
  candidates: unknown[];
  attempts: unknown[];
  final: unknown;
  truncated: boolean;
  candidatesTotal: number;
  attemptsTotal: number;
  request: Record<string, unknown>;
};

function assertTracedTrace(body: TracedResponseBody) {
  assert.equal(body.available, true);
  assert.equal(body.reason, '');
  assert.equal(body.truncated, true);
  assert.equal(body.candidatesTotal, 51);
  assert.equal(body.attemptsTotal, 21);
  assert.equal(body.candidates.length, 2);
  assert.equal(body.attempts.length, 2);
  assert.equal(body.candidates[1].resourceName, SENTINEL);
  assert.equal(body.attempts[0].retry, false);
  assert.equal(body.attempts[1].retry, true);
  assert.equal(body.attempts[0].upstreamStatus, 429);
  assert.equal(body.attempts[1].upstreamStatus, 502);
  assert.equal(body.attempts[0].upstreamKeyPrefix, '****wxyz');
  assert.equal(body.attempts[1].upstreamKeyPrefix, '****0002');
  assert.equal(body.final.finalUpstreamKeyPrefix, '****0002');
  assert.equal(body.final.errorCategory, 'upstream_unavailable');
  assert.equal(body.final.finalUpstreamKeyId, 12);
  assert.equal(body.final.responseType, 'json');
  assert.equal(body.final.retryCount, 1);
  assert.equal(body.final.failoverCount, 1);
}

function assertTracedRequest(body: TracedResponseBody, created: string) {
  assert.deepEqual(body.request, {
    requestId: 'req-attr-1',
    at: created,
    aggregateId: 9,
    aggregateName: '归因聚合',
    aggregateSlug: 'attr-agg',
    clientModel: 'client-model',
    protocol: 'anthropic',
    endpointType: 'messages',
    isStream: true,
    accessKeyId: 7,
    accessKeyName: '手机',
    accessKeyMask: '****wxyz',
    status: 502,
    errorCategory: 'upstream_unavailable',
    durationMs: 120,
    responseType: 'json',
    inputTokens: 100,
    outputTokens: 50,
    cacheReadTokens: 12,
    cacheWriteTokens: 5,
    cost: 0.25,
    costUnknown: 0,
  });
}

function assertNoSecretLeak(payload: string) {
  for (const secret of [
    'SECRET_BODY_SENTINEL',
    'SECRET_HEADER_SENTINEL',
    'SECRET_URL_SENTINEL',
    'SECRET_UPSTREAM_SENTINEL',
    'secret.example.test',
  ]) {
    assert.equal(payload.includes(secret), false, '响应泄露 ' + secret);
  }
  assert.equal(payload.includes('"attribution"'), false);
}

test('归因详情：有轨迹返回完整字段、截断信息、no-store、无敏感原文且不写审计', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  const { id, created } = seedTracedRow(ctx);
  const auditBefore = auditCount(ctx.db);
  const res = await ctx.request('GET', '/api/v1/logs/access/' + id + '/attribution');
  assert.equal(res.statusCode, 200, res.payload);
  assert.equal(res.headers['cache-control'], 'no-store');
  const body = json(res).data;
  assertTracedTrace(body);
  assertTracedRequest(body, created);
  assertNoSecretLeak(res.payload);
  assert.equal(auditCount(ctx.db), auditBefore, '读取归因不写审计');
});

function seedLegacyRow(ctx: AttrCtx) {
  return insertLog(ctx.db, {
    target_id: 2,
    target_name: '历史聚合',
    slug: 'legacy-agg',
    path: '/ai/legacy-agg/v1/embeddings',
    variant: '/v1/embeddings',
    status: 502,
    duration_ms: 33,
    input_tokens: 11,
    output_tokens: 22,
    request_id: 'req-legacy',
    detail: {
      client_model: 'legacy\u0000model',
      protocol: 'openai',
      access_key_id: 8,
      access_key_name: '旧设备',
      access_key_mask: '****old1',
      cache: { read_tokens: 3, creation_tokens: 4 },
      cost: 0.5,
      cost_unknown: true,
      body: 'SECRET_LEGACY_BODY',
    },
  });
}

function assertLegacySummary(data: LegacyResponseBody, payload: string) {
  assert.equal(data.available, false);
  assert.equal(data.reason, 'legacy');
  assert.deepEqual(data.candidates, []);
  assert.deepEqual(data.attempts, []);
  assert.equal(data.final, null);
  assert.equal(data.truncated, false);
  assert.equal(data.candidatesTotal, 0);
  assert.equal(data.attemptsTotal, 0);
  assert.equal(data.request.clientModel, 'legacymodel');
  assert.equal(data.request.endpointType, 'embeddings');
  assert.equal(data.request.responseType, '');
  assert.equal(data.request.accessKeyId, 8);
  assert.equal(data.request.accessKeyName, '旧设备');
  assert.equal(data.request.accessKeyMask, '****old1');
  assert.equal(data.request.status, 502);
  assert.equal(data.request.errorCategory, 'gateway_internal');
  assert.equal(data.request.cacheReadTokens, 3);
  assert.equal(data.request.cacheWriteTokens, 4);
  assert.equal(data.request.cost, 0.5);
  assert.equal(data.request.costUnknown, 1);
  assert.equal(payload.includes('SECRET_LEGACY_BODY'), false);
}

async function assertLegacyCategories(ctx: AttrCtx) {
  const cases: Array<[Record<string, unknown>, number, string, string]> = [
    [{}, 499, 'client_abort', '/ai/attr-agg/v1/messages'],
    [{ stream_error: true }, 200, 'stream_mid_error', '/ai/attr-agg/v1/chat/completions'],
    [{}, 429, 'gateway_quota', '/ai/attr-agg/v1/chat/completions'],
    [{}, 400, 'gateway_invalid', '/ai/attr-agg/v1/chat/completions'],
    [{}, 500, 'gateway_internal', '/ai/attr-agg/v1/responses'],
    [{}, 200, 'none', '/ai/attr-agg/v1/responses/compact'],
    [
      { error: { type: 'upstream_error', code: 429, status_code: 502 } },
      502,
      'upstream_rate_limited',
      '/ai/attr-agg/v1/rerank',
    ],
    [
      { error: { type: 'http_error', code: 0, status_code: 400 } },
      400,
      'gateway_invalid',
      '/ai/attr-agg/v1/moderations',
    ],
    [{}, 200, 'none', '/ai/attr-agg/v1/audio/speech'],
    [{}, 200, 'none', '/ai/attr-agg/v1/audio/transcriptions'],
    [{}, 200, 'none', '/ai/attr-agg/v1/images/generations'],
    [{}, 200, 'none', '/ai/attr-agg/v1/videos'],
    [{}, 200, 'none', '/ai/attr-agg/v1/messages/count_tokens'],
  ];
  for (const [detail, status, category, path] of cases) {
    const id = insertLog(ctx.db, { path, status, variant: path, detail });
    const res = await ctx.request('GET', '/api/v1/logs/access/' + id + '/attribution');
    assert.equal(res.statusCode, 200, path + ' ' + res.payload);
    assert.equal(json(res).data.request.errorCategory, category, path);
  }
}

async function assertEndpointInference(ctx: AttrCtx) {
  const endpointCases: Array<[string, string]> = [
    ['/ai/attr-agg/v1/chat/completions', 'chat'],
    ['/ai/attr-agg/v1/messages/count_tokens', 'count_tokens'],
    ['/ai/attr-agg/v1/responses', 'responses'],
    ['/ai/attr-agg/v1/rerank', 'rerank'],
    ['/ai/attr-agg/v1/moderations', 'moderation'],
    ['/ai/attr-agg/v1/audio/speech', 'tts'],
    ['/ai/attr-agg/v1/audio/transcriptions', 'asr'],
    ['/ai/attr-agg/v1/images/generations', 'image'],
    ['/ai/attr-agg/v1/videos', 'video'],
    ['/other/path', ''],
  ];
  for (const [path, expected] of endpointCases) {
    const id = insertLog(ctx.db, { path, variant: path, detail: {} });
    const res = await ctx.request('GET', '/api/v1/logs/access/' + id + '/attribution');
    assert.equal(json(res).data.request.endpointType, expected, path);
  }
}

test('归因历史行：available=false legacy 摘要与固定枚举推导', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  const legacyId = seedLegacyRow(ctx);
  const legacy = await ctx.request('GET', '/api/v1/logs/access/' + legacyId + '/attribution');
  assert.equal(legacy.statusCode, 200, legacy.payload);
  assert.equal(legacy.headers['cache-control'], 'no-store');
  assertLegacySummary(json(legacy).data, legacy.payload);
  await assertLegacyCategories(ctx);
  await assertEndpointInference(ctx);
});

test('归因边界：非 AI 422、不存在/超保留期 404、非法 id 422、未知参数 422', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  const nonAi = insertLog(ctx.db, { kind: 'subscription', detail: '{}' });
  const nonAiRes = await ctx.request('GET', `/api/v1/logs/access/${nonAi}/attribution`);
  assert.equal(nonAiRes.statusCode, 422, nonAiRes.payload);
  assert.equal(json(nonAiRes).error.code, 'not_ai_log');
  assert.equal(json(nonAiRes).error.message, '只有 AI 访问日志支持归因');

  const missing = await ctx.request('GET', '/api/v1/logs/access/999999/attribution');
  assert.equal(missing.statusCode, 404, missing.payload);
  assert.equal(json(missing).error.code, 'not_found');

  const oldIso = new Date(Date.now() - 100 * DAY).toISOString();
  const expired = insertLog(ctx.db, { created_at: oldIso, detail: { attribution: compact() } });
  const expiredRes = await ctx.request('GET', `/api/v1/logs/access/${expired}/attribution`);
  assert.equal(expiredRes.statusCode, 404, expiredRes.payload);
  assert.equal(json(expiredRes).error.code, 'not_found');

  for (const badId of ['0', 'abc', '1.5', '-1', '0001', '1234567890123']) {
    const res = await ctx.request('GET', `/api/v1/logs/access/${badId}/attribution`);
    assert.equal(res.statusCode, 422, `${badId} → ${res.payload}`);
  }
  const recent = insertLog(ctx.db, { detail: {} });
  const unknown = await ctx.request('GET', `/api/v1/logs/access/${recent}/attribution?foo=1`);
  assert.equal(unknown.statusCode, 422, unknown.payload);
  assert.equal(json(unknown).error.code, 'unknown_query_parameter');
  const post = await ctx.request('POST', `/api/v1/logs/access/${recent}/attribution`, {
    body: {},
  });
  assert.equal(post.statusCode, 405, post.payload);
});

test('归因保留期边界：按 log_retention_days 判定 404 与可读', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  const tenDaysOld = insertLog(ctx.db, {
    created_at: new Date(Date.now() - 10 * DAY).toISOString(),
    detail: {},
  });
  ctx.db
    .prepare(
      `INSERT INTO settings (key, value) VALUES ('log_retention_days', '7')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run();
  const denied = await ctx.request('GET', `/api/v1/logs/access/${tenDaysOld}/attribution`);
  assert.equal(denied.statusCode, 404, denied.payload);
  ctx.db.prepare("UPDATE settings SET value = '30' WHERE key = 'log_retention_days'").run();
  const ok = await ctx.request('GET', `/api/v1/logs/access/${tenDaysOld}/attribution`);
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.equal(json(ok).data.available, false);
});

test('归因权限：Cookie/读写 PAT/只读 PAT 200、匿名 401、读取不写审计', async (t) => {
  const ctx = await createPatContext(t);
  const logId = insertLog(ctx.db, {
    created_at: new Date(Date.now() - 1000).toISOString(),
    detail: { attribution: compact(), access_key_id: 3, access_key_mask: '****abcd' },
  });
  const readonly = await ctx.createToken({ name: 'R-attr', permission: 'readonly' });
  const readwrite = await ctx.createToken({ name: 'W-attr', permission: 'readwrite' });
  const auditBefore = auditCount(ctx.db);
  const session = await ctx.request('GET', `/api/v1/logs/access/${logId}/attribution`);
  assert.equal(session.statusCode, 200, session.body);
  const ro = await ctx.inject('GET', `/api/v1/logs/access/${logId}/attribution`, {
    headers: patAuth(readonly.token),
  });
  assert.equal(ro.statusCode, 200, ro.body);
  const rw = await ctx.inject('GET', `/api/v1/logs/access/${logId}/attribution`, {
    headers: patAuth(readwrite.token),
  });
  assert.equal(rw.statusCode, 200, rw.body);
  const anon = await ctx.inject('GET', `/api/v1/logs/access/${logId}/attribution`);
  assert.equal(anon.statusCode, 401);
  assert.equal(auditCount(ctx.db), auditBefore, '读取不新增审计事件');
});

function seedFilterRows(ctx: AttrCtx) {
  const retryId = insertLog(ctx.db, {
    status: 502,
    path: '/ai/attr-agg/v1/messages',
    request_id: 'req-retry',
    detail: {
      access_key_id: 7,
      access_key_name: '手机',
      access_key_mask: '****wxyz',
      attribution: compact({
        retryCount: 1,
        failoverCount: 0,
        errorCategory: 'upstream_unavailable',
      }),
      other_key: 'keep-me',
    },
  });
  const failoverId = insertLog(ctx.db, {
    status: 502,
    request_id: 'req-failover',
    detail: {
      attribution: compact({
        retryCount: 0,
        failoverCount: 1,
        errorCategory: 'upstream_rate_limited',
      }),
    },
  });
  const plainId = insertLog(ctx.db, {
    status: 200,
    request_id: 'req-plain',
    detail: { attribution: compact({ retryCount: 0, failoverCount: 0, errorCategory: 'none' }) },
  });
  const legacyId = insertLog(ctx.db, {
    status: 200,
    request_id: 'req-legacy-row',
    detail: { access_key_id: 8, access_key_mask: '****old8', other_key: 'legacy-keep' },
  });
  const nonAiId = insertLog(ctx.db, { kind: 'subscription', detail: '{}' });
  insertLog(ctx.db, {
    created_at: new Date(Date.now() - 10 * DAY).toISOString(),
    detail: { attribution: compact({ retryCount: 1, errorCategory: 'none' }) },
  });
  return { retryId, failoverId, plainId, legacyId, nonAiId };
}

async function filterIds(ctx: AttrCtx, url: string) {
  const res = await ctx.request('GET', '/api/v1/logs/access?' + url + '&pageSize=200');
  assert.equal(res.statusCode, 200, url + ' → ' + res.payload);
  return (json(res).data as Array<{ id: number }>).map((item) => item.id);
}

async function assertFilterResults(ctx: AttrCtx, ids: ReturnType<typeof seedFilterRows>) {
  assert.deepEqual(await filterIds(ctx, 'retried=true'), [ids.retryId]);
  assert.deepEqual(
    (await filterIds(ctx, 'retried=false')).sort(),
    [ids.failoverId, ids.plainId].sort(),
  );
  assert.deepEqual(await filterIds(ctx, 'failover=true'), [ids.failoverId]);
  assert.deepEqual(
    (await filterIds(ctx, 'failover=false')).sort(),
    [ids.retryId, ids.plainId].sort(),
  );
  assert.deepEqual(await filterIds(ctx, 'errorCategory=upstream_unavailable'), [ids.retryId]);
  assert.deepEqual(await filterIds(ctx, 'errorCategory=upstream_rate_limited'), [ids.failoverId]);
  assert.deepEqual(await filterIds(ctx, 'errorCategory=none'), [ids.plainId]);
  assert.deepEqual(await filterIds(ctx, 'retried=false&failover=false&errorCategory=none'), [
    ids.plainId,
  ]);
  assert.deepEqual(
    await filterIds(
      ctx,
      'retried=false&failover=true&errorCategory=upstream_rate_limited&kind=ai&status=error',
    ),
    [ids.failoverId],
  );
  assert.deepEqual(await filterIds(ctx, 'kind=ai&retried=true'), [ids.retryId]);
  assert.equal((await filterIds(ctx, 'retried=true&kind=ai')).includes(ids.legacyId), false);
  assert.equal((await filterIds(ctx, 'retried=false')).includes(ids.nonAiId), false);
  const paged = json(
    await ctx.request('GET', '/api/v1/logs/access?retried=false&pageSize=1&page=1'),
  );
  assert.equal(paged.data.length, 1);
  assert.equal(paged.pagination.total, 2);
  assert.equal(paged.pagination.totalPages, 2);
}

async function assertInvalidFilters(ctx: AttrCtx) {
  for (const query of [
    'errorCategory=bogus',
    'retried=1',
    'retried=yes',
    'failover=1',
    'failover=yes',
    'foo=1',
  ]) {
    const res = await ctx.request('GET', '/api/v1/logs/access?' + query);
    assert.equal(res.statusCode, 422, query + ' → ' + res.payload);
  }
  const service = createLogQueryService({ db: ctx.db, readRetentionDays: () => 90 });
  assert.throws(
    () => service.listAccessLogs({ errorCategory: 'bogus' }),
    (err: unknown) => {
      const error = err as { status?: number; extra?: { code?: string; fieldErrors?: unknown[] } };
      assert.equal(error.status, 422);
      assert.equal(error.extra?.code, 'validation_failed');
      assert.ok(error.extra?.fieldErrors?.length);
      return true;
    },
  );
}

async function assertListStripping(ctx: AttrCtx, ids: ReturnType<typeof seedFilterRows>) {
  const list = await ctx.request('GET', '/api/v1/logs/access?pageSize=200');
  const body = json(list);
  const retryRow = body.data.find((item: { id: number }) => item.id === ids.retryId);
  assert.ok(retryRow);
  assert.equal(retryRow.accessKeyId, 7);
  assert.equal(retryRow.accessKeyName, '手机');
  assert.equal(retryRow.accessKeyMask, '****wxyz');
  assert.equal(retryRow.requestId, 'req-retry');
  assert.equal(Object.hasOwn(retryRow.detail, 'attribution'), false);
  assert.equal(retryRow.detail.other_key, 'keep-me');
  assert.equal(retryRow.detail.access_key_mask, '****wxyz');
  const legacyRow = body.data.find((item: { id: number }) => item.id === ids.legacyId);
  assert.ok(legacyRow);
  assert.equal(legacyRow.accessKeyMask, '****old8');
  assert.equal(legacyRow.detail.other_key, 'legacy-keep');
  const nonAiRow = body.data.find((item: { id: number }) => item.id === ids.nonAiId);
  assert.ok(nonAiRow);
  assert.equal(nonAiRow.accessKeyMask, '');
  assert.equal(list.payload.includes(SENTINEL), false, '列表不得展开完整轨迹');
  assert.equal(list.payload.includes('"attribution"'), false);
}

test('访问日志新筛选：retried/failover/errorCategory 与既有条件 AND、非法值 422', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  const ids = seedFilterRows(ctx);
  await assertFilterResults(ctx, ids);
  await assertInvalidFilters(ctx);
  await assertListStripping(ctx, ids);
});

test('保留期清理：轨迹随 access_logs 同生命周期删除，旧行归因 404 且列表无行', async (t) => {
  const ctx = await createB3bApp();
  t.after(() => closeB3b(ctx));
  const oldId = insertLog(ctx.db, {
    created_at: new Date(Date.now() - 100 * DAY).toISOString(),
    detail: { attribution: compact() },
  });
  const recentId = insertLog(ctx.db, {
    detail: { attribution: compact() },
  });
  type MinimalContext = {
    db: Parameters<typeof runLogRetention>[0]['db'];
    services: { b5a?: { pruneAiUsageCounters?: () => number } };
  };
  (runLogRetention as (input: MinimalContext) => void)({ db: ctx.db, services: {} });
  const oldRow = ctx.db
    .prepare('SELECT COUNT(*) AS n FROM access_logs WHERE id = ?')
    .get(oldId) as {
    n: number;
  };
  assert.equal(Number(oldRow.n), 0, '过期访问日志及其归因已删除');
  const oldRes = await ctx.request('GET', `/api/v1/logs/access/${oldId}/attribution`);
  assert.equal(oldRes.statusCode, 404, oldRes.payload);
  const recentRes = await ctx.request('GET', `/api/v1/logs/access/${recentId}/attribution`);
  assert.equal(recentRes.statusCode, 200, recentRes.payload);
  assert.equal(json(recentRes).data.available, true);
  const list = json(await ctx.request('GET', '/api/v1/logs/access?pageSize=200'));
  const listIds = (list.data as Array<{ id: number }>).map((item) => item.id);
  assert.equal(listIds.includes(oldId), false);
  assert.equal(listIds.includes(recentId), true);
});

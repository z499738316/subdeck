/*
 * 失败链路归因采集 HTTP 验收（AC-13 网关侧）：采样开关、成功/失败/超时/网络、
 * 多密钥/thinking 重试、主备与常规切换、跳过候选、流式错误、499、预算/配额 429、
 * count_tokens/非对话、51 候选边界、脱敏与 8000 预算。
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  closeB5a,
  createB5aApp,
  createLoopbackFetch,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';
import type { PlatformDatabase } from '../src/types/db.js';
import {
  ATTRIBUTION_ERROR_CATEGORIES,
  ATTRIBUTION_SKIP_REASONS,
} from '../src/shared/ai/attribution.js';
import { decodeAttribution } from '../src/shared/ai/attribution-codec.js';
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type TestJson = any;

const TOKEN = 'att-token-0001-wxyz';
const SLUG = 'att-agg';
const AGG_NAME = '归因聚合';
const UPSTREAM_KEY = 'sk-att-upstream-secret';

type AdminCall = (
  method: string,
  url: string,
  body?: unknown,
) => Promise<{ status: number; payload: string; json: TestJson }>;
type GatewayOptions = {
  token?: string;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
};
type GatewayResult = { status: number; text: string; json: TestJson; requestId: string };

function listen(server: http.Server) {
  return new Promise<number>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve((server.address() as { port: number }).port));
  });
}

function sendJson(res: http.ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

function anthropicOk(res: http.ServerResponse, tokens = 10) {
  sendJson(res, 200, {
    id: 'msg_att',
    type: 'message',
    role: 'assistant',
    model: 'up-model',
    content: [{ type: 'text', text: 'ok' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: Math.floor(tokens / 2), output_tokens: Math.ceil(tokens / 2) },
  });
}

function openAiOk(res: http.ServerResponse, tokens = 10) {
  sendJson(res, 200, {
    id: 'chatcmpl-att',
    object: 'chat.completion',
    model: 'up-model',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: Math.floor(tokens / 2), completion_tokens: Math.ceil(tokens / 2) },
  });
}

function embeddingsOk(res: http.ServerResponse) {
  sendJson(res, 200, {
    object: 'list',
    model: 'embed-up',
    data: [{ object: 'embedding', index: 0, embedding: [0.1] }],
    usage: { prompt_tokens: 3, total_tokens: 3 },
  });
}

function readBody(req: http.IncomingMessage): Promise<TestJson> {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : null);
      } catch {
        resolve(null);
      }
    });
  });
}

function makeAdmin(context: { app: TestJson; cookie: string }): AdminCall {
  return async (method, url, body) => {
    const res = await context.app.inject({
      method,
      url,
      headers: {
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        cookie: context.cookie,
      },
      payload: body === undefined ? undefined : JSON.stringify(body),
    });
    return {
      status: res.statusCode,
      payload: res.payload,
      json: res.payload ? JSON.parse(res.payload) : null,
    };
  };
}

function makeCall(base: string, slug = SLUG) {
  return async (pathname: string, options: GatewayOptions = {}): Promise<GatewayResult> => {
    const headers: Record<string, string> = { ...options.headers };
    const token = options.token === undefined ? TOKEN : options.token;
    if (token) headers['x-api-key'] = token;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${base}/ai/${slug}${pathname}`, {
      method: options.method || (options.body !== undefined ? 'POST' : 'GET'),
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    const text = await response.text();
    let json: TestJson = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* ignore */
    }
    return {
      status: response.status,
      text,
      json,
      requestId: response.headers.get('request-id') || '',
    };
  };
}

type HarnessOptions = {
  times?: Record<string, number>;
  clock?: () => number;
};

async function createHarness(
  t: TestContext,
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => unknown,
  seed: (env: { db: PlatformDatabase; key: Buffer }, port: number) => unknown,
  options: HarnessOptions = {},
) {
  const upstream = http.createServer(handler);
  const port = await listen(upstream);
  const context = await createB5aApp({
    withAdmin: true,
    fetchImpl: createLoopbackFetch().fetchImpl,
    b5aTimeouts: options.times || null,
    b5aClock: options.clock,
    seed: (env: TestJson) => seed(env, port),
  } as never);
  t.after(async () => {
    upstream.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.close(resolve));
  });
  const base = await context.listen();
  return {
    context,
    db: context.db,
    base,
    port,
    admin: makeAdmin(context as never),
    call: makeCall(base),
  };
}

type Harness = Awaited<ReturnType<typeof createHarness>>;

function chatEndpoints() {
  return [
    { name: 'openai', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    { name: 'messages', type: 'anthropic', path: '/v1/messages', method: 'POST' },
  ];
}

function chatModel(model = 'up-model', mappings = ['client-model'], endpoints?: unknown[]) {
  return {
    model,
    mappings,
    enabled: true,
    weight: 10,
    type: 'chat',
    typeConfig: {},
    limits: {},
    endpoints: endpoints || chatEndpoints(),
  };
}

function embedModel() {
  return {
    model: 'embed-up',
    mappings: ['embed-model'],
    enabled: true,
    weight: 10,
    type: 'embedding',
    typeConfig: {},
    limits: {},
    endpoints: [{ name: 'emb', type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
  };
}

function addResource(
  env: { db: PlatformDatabase; key: Buffer },
  port: number,
  options: {
    slug?: string;
    name?: string;
    models?: unknown[];
    protocol?: string;
    pathPrefix?: string;
  } = {},
) {
  const slug = options.slug || 'att-res';
  const resourceId = seedAiResource(env.db, {
    slug,
    name: options.name || '归因资源',
    model: 'up-model',
    mappings: ['client-model'],
    protocol: options.protocol || 'anthropic',
    baseUrl: `http://127.0.0.1:${port}${options.pathPrefix || ''}`,
    models: options.models || [chatModel()],
  } as never);
  seedUpstreamKey(env.db, env.key, resourceId, { key: UPSTREAM_KEY, name: '上游主密钥' });
  return resourceId;
}

function chatTarget(resourceId: number, model = 'up-model', extra: Record<string, unknown> = {}) {
  return { resourceId, model, type: 'chat', priority: 10, weight: 10, ...extra };
}

function addAggregate(
  env: { db: PlatformDatabase; key: Buffer },
  options: {
    slug?: string;
    name?: string;
    token?: string;
    targets: unknown[];
    mode?: string;
    budget?: unknown;
  },
) {
  return seedAiAggregate(env.db, {
    slug: options.slug || SLUG,
    name: options.name || AGG_NAME,
    token: options.token || TOKEN,
    targets: options.targets,
    mode: options.mode || 'primary_backup',
    budget: options.budget || null,
  } as never);
}

async function waitRow(db: PlatformDatabase, requestId: string) {
  assert.ok(requestId, '响应应带 request-id');
  for (let index = 0; index < 80; index += 1) {
    const row = db
      .prepare(
        "SELECT * FROM access_logs WHERE kind = 'ai' AND request_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(requestId) as { status: number; detail: string } | undefined;
    if (row) {
      const detail = JSON.parse(row.detail) as Record<string, TestJson>;
      return {
        status: Number(row.status),
        detail,
        raw: row.detail,
        trace: detail.attribution ? decodeAttribution(detail.attribution) : null,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`未找到访问日志 ${requestId}`);
}

function messagesBody(extra: Record<string, unknown> = {}) {
  return {
    model: 'client-model',
    max_tokens: 32,
    messages: [{ role: 'user', content: 'hi' }],
    ...extra,
  };
}

function messagesCall(h: Harness, extra: Record<string, unknown> = {}) {
  return h.call('/v1/messages', {
    headers: { 'anthropic-version': '2023-06-01' },
    body: messagesBody(extra),
  });
}

function resetCooldown(h: Harness) {
  h.db
    .prepare(
      "UPDATE ai_upstream_keys SET cooldown_until = NULL, failure_count = 0, last_error_code = ''",
    )
    .run();
  (h.context.app as TestJson)?.services?.b5a?.runtime?.state?.reset?.();
}

function assertFixedEnums(trace: NonNullable<Awaited<ReturnType<typeof waitRow>>['trace']>) {
  assert.ok(
    (ATTRIBUTION_ERROR_CATEGORIES as readonly string[]).includes(trace.final.errorCategory),
  );
  for (const item of trace.attempts) {
    assert.ok((ATTRIBUTION_ERROR_CATEGORIES as readonly string[]).includes(item.errorCategory));
  }
  for (const item of trace.candidates) {
    assert.ok([...ATTRIBUTION_SKIP_REASONS, ''].includes(item.skipReason));
  }
}

function assertSuccessTraceShape(trace: Awaited<ReturnType<typeof waitRow>>['trace']) {
  assert.ok(trace);
  assert.equal(trace.candidatesTotal, 1);
  assert.equal(trace.attemptsTotal, 1);
  assert.equal(trace.retryCount, 0);
  assert.equal(trace.failoverCount, 0);
  assert.equal(trace.truncated, false);
  const candidate = trace.candidates[0];
  assert.equal(candidate?.index, 1);
  assert.equal(candidate?.resourceName, '归因资源');
  assert.equal(candidate?.resourceSlug, 'att-res');
  assert.equal(candidate?.model, 'client-model');
  assert.equal(candidate?.upstreamModel, 'up-model');
  assert.equal(candidate?.modelType, 'chat');
  assert.equal(candidate?.targetType, 'chat');
  assert.equal(candidate?.mode, 'primary_backup');
  assert.equal(candidate?.priority, 10);
  assert.equal(candidate?.weight, 10);
  assert.equal(candidate?.attempted, true);
  assert.equal(candidate?.skipReason, '');
  assert.deepEqual(candidate?.attemptIndexes, [1]);
  const attempt = trace.attempts[0];
  assert.equal(attempt?.index, 1);
  assert.equal(attempt?.candidateIndex, 1);
  assert.equal(attempt?.resourceId, candidate?.resourceId);
  assert.equal(attempt?.model, 'client-model');
  assert.equal(attempt?.upstreamModel, 'up-model');
  assert.equal(attempt?.upstreamKeyOrdinal, 1);
  assert.ok((attempt?.upstreamKeyId || 0) > 0);
  assert.equal(attempt?.upstreamKeyName, '上游主密钥');
  assert.equal(attempt?.upstreamKeyPrefix, '****test');
  assert.equal(attempt?.upstreamStatus, 200);
  assert.equal(attempt?.errorCategory, 'none');
  assert.equal(attempt?.retry, false);
  assert.equal(attempt?.failover, false);
  assert.equal(attempt?.result, 'success');
  assert.equal(attempt?.streamError, false);
  assert.ok((attempt?.durationMs || 0) >= 0);
  assert.equal(trace.final.clientStatus, 200);
  assert.equal(trace.final.errorCategory, 'none');
  assert.equal(trace.final.finalCandidateIndex, 1);
  assert.equal(trace.final.finalAttemptIndex, 1);
  assert.equal(trace.final.finalResourceId, candidate?.resourceId);
  assert.equal(trace.final.finalResourceName, '归因资源');
  assert.equal(trace.final.finalModel, 'client-model');
  assert.equal(trace.final.finalUpstreamModel, 'up-model');
  assert.equal(trace.final.finalUpstreamKeyOrdinal, 1);
  assert.equal(trace.final.finalUpstreamKeyName, '上游主密钥');
  assert.equal(trace.final.responseType, 'json');
  assertFixedEnums(trace);
}

function successHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  readBody(req).then(() => {
    if (req.url === '/v1/messages') anthropicOk(res);
    else if (req.url === '/v1/chat/completions') openAiOk(res);
    else if (req.url === '/v1/embeddings') embeddingsOk(res);
    else if (req.url === '/v1/messages/count_tokens') sendJson(res, 200, { input_tokens: 9 });
    else sendJson(res, 404, {});
  });
}

function assertSuccessDetails(row: Awaited<ReturnType<typeof waitRow>>) {
  assert.ok(row.detail.attribution.v === 1);
  assert.deepEqual(Object.keys(row.detail.attribution).sort(), [
    'a',
    'at',
    'c',
    'ct',
    'ec',
    'f',
    'fo',
    'rt',
    't',
    'v',
  ]);
  assert.equal(row.detail.access_key_mask, '****wxyz');
  assert.equal(row.detail.candidate_index, 1);
  assert.equal(row.detail.upstream_attempts, 1);
  assert.ok(row.detail.upstream_key_id > 0);
  assertSuccessTraceShape(row.trace);
}

async function assertSamplingToggleRecords(h: Harness) {
  const countSamples = () =>
    Number((h.db.prepare('SELECT COUNT(*) AS n FROM ai_request_samples').get() as { n: number }).n);
  const before = countSamples();
  assert.equal(before, 0, '默认采样关闭');
  (h.context.app as TestJson).services.b5a.sampling.updateConfig({
    enabled: true,
    ratioPercent: 100,
    maxPerHour: 1000,
    retentionHours: 24,
  });
  const sampled = await messagesCall(h);
  assert.equal(sampled.status, 200, sampled.text);
  const sampledRow = await waitRow(h.db, sampled.requestId);
  assertSuccessTraceShape(sampledRow.trace);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(countSamples() > before, '采样开启后写入采样表');
  const columns = (
    h.db.prepare('PRAGMA table_info(ai_request_samples)').all() as Array<{ name: string }>
  ).map((col) => col.name);
  assert.equal(
    columns.some((name) => name.includes('access_key')),
    false,
  );
  assert.equal(columns.includes('attribution'), false);
}

test('成功请求归因齐全；采样关闭与开启均记录，采样表列口径不变', async (t) => {
  const h = await createHarness(t, successHandler, (env, port) => {
    addResource(env, port, { models: [chatModel(), embedModel()] });
    addAggregate(env, {
      targets: [chatTarget(1), chatTarget(1, 'embed-up', { type: 'embedding', priority: 10 })],
    });
  });
  const messages = await messagesCall(h);
  assert.equal(messages.status, 200, messages.text);
  const row = await waitRow(h.db, messages.requestId);
  assertSuccessDetails(row);
  assert.equal(row.trace?.attempts[0]?.endpointType, 'anthropic');
  assert.equal(row.trace?.attempts[0]?.protocol, 'anthropic');
  const chat = await h.call('/v1/chat/completions', {
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(chat.status, 200, chat.text);
  const chatRow = await waitRow(h.db, chat.requestId);
  assert.equal(chatRow.trace?.attempts[0]?.endpointType, 'openai');
  assert.equal(chatRow.trace?.attempts[0]?.protocol, 'openai');
  assertSuccessDetails(chatRow);
  await assertSamplingToggleRecords(h);
});

test('上游 400/401/429/500 失败尝试与最终错误类别/既有日志字段回归', async (t) => {
  const state = { status: 400 };
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then(() => {
      sendJson(res, state.status, {
        type: 'error',
        error: { type: 'api_error', message: 'up err' },
      });
    });
  };
  const h = await createHarness(t, handler, (env, port) => {
    const rid = addResource(env, port);
    addAggregate(env, { targets: [chatTarget(rid)] });
  });
  const cases: Array<[number, number, string]> = [
    [400, 400, 'upstream_rejected'],
    [401, 502, 'upstream_auth'],
    [429, 429, 'upstream_rate_limited'],
    [500, 502, 'upstream_unavailable'],
  ];
  for (const [upstream, clientStatus, category] of cases) {
    resetCooldown(h);
    state.status = upstream;
    const result = await messagesCall(h);
    assert.equal(result.status, clientStatus, `upstream=${upstream} ${result.text}`);
    const row = await waitRow(h.db, result.requestId);
    const trace = row.trace;
    assert.ok(trace, `upstream=${upstream}`);
    assert.equal(trace.final.errorCategory, category, `upstream=${upstream}`);
    assert.equal(trace.attempts[0]?.upstreamStatus, upstream);
    assert.equal(trace.attempts[0]?.errorCategory, category);
    assert.equal(trace.attempts[0]?.result, 'failed');
    assert.equal(trace.attempts[0]?.retry, false);
    assert.equal(trace.attempts[0]?.failover, false);
    assert.equal(trace.attemptsTotal, 1);
    assert.equal(row.detail.upstream_attempts, 1);
    assert.equal(row.detail.candidate_index, 1);
    assert.equal(row.detail.error.type, 'upstream_error');
    assert.equal(row.detail.error.code, upstream);
    assertFixedEnums(trace);
  }
});

test('上游超时与网络失败归入 upstream_timeout/upstream_network', async (t) => {
  const slowHandler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then(() => {
      req.on('close', () => res.end());
    });
  };
  const timeoutH = await createHarness(
    t,
    slowHandler,
    (env, port) => {
      const rid = addResource(env, port);
      addAggregate(env, { targets: [chatTarget(rid)] });
    },
    { times: { chat: 60 } },
  );
  const timedOut = await messagesCall(timeoutH);
  assert.equal(timedOut.status, 504, timedOut.text);
  const timeoutRow = await waitRow(timeoutH.db, timedOut.requestId);
  assert.equal(timeoutRow.trace?.final.errorCategory, 'upstream_timeout');
  assert.equal(timeoutRow.trace?.attempts[0]?.errorCategory, 'upstream_timeout');
  assert.equal(timeoutRow.trace?.attempts[0]?.upstreamStatus, 0);

  const networkH = await createHarness(
    t,
    () => {},
    (env) => {
      const rid = addResource(env, 1, { pathPrefix: '' });
      addAggregate(env, { targets: [chatTarget(rid)] });
    },
  );
  resetCooldown(networkH);
  const networkFail = await messagesCall(networkH);
  assert.equal(networkFail.status, 502, networkFail.text);
  const networkRow = await waitRow(networkH.db, networkFail.requestId);
  assert.equal(networkRow.trace?.final.errorCategory, 'upstream_network');
  assert.equal(networkRow.trace?.attempts[0]?.errorCategory, 'upstream_network');
  assert.equal(networkRow.trace?.attempts[0]?.upstreamStatus, 0);
});

function multiKeyHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  readBody(req).then(() => {
    if (req.headers['x-api-key'] === 'sk-key-one') {
      sendJson(res, 429, { type: 'error', error: { type: 'rate_limit_error', message: 'slow' } });
      return;
    }
    anthropicOk(res);
  });
}

function seedMultiKeyUpstream(env: { db: PlatformDatabase; key: Buffer }, port: number) {
  const rid = seedAiResource(env.db, {
    slug: 'att-res',
    name: '归因资源',
    model: 'up-model',
    protocol: 'anthropic',
    baseUrl: `http://127.0.0.1:${port}`,
    models: [chatModel()],
  } as never);
  const k1 = seedUpstreamKey(env.db, env.key, rid, { key: 'sk-key-one', name: '密钥一', sort: 0 });
  const k2 = seedUpstreamKey(env.db, env.key, rid, { key: 'sk-key-two', name: '密钥二', sort: 1 });
  env.db.prepare('UPDATE ai_upstream_keys SET key_prefix = ? WHERE id = ?').run('sk-k****one', k1);
  env.db.prepare('UPDATE ai_upstream_keys SET key_prefix = ? WHERE id = ?').run('sk-k****two', k2);
  addAggregate(env, { targets: [chatTarget(rid)] });
}

function assertMultiKeyTrace(trace: NonNullable<Awaited<ReturnType<typeof waitRow>>['trace']>) {
  assert.equal(trace.attemptsTotal, 2);
  assert.equal(trace.attempts.length, 2);
  assert.equal(trace.retryCount, 1);
  assert.equal(trace.failoverCount, 0);
  const [first, second] = trace.attempts;
  assert.equal(first?.upstreamKeyOrdinal, 1);
  assert.equal(first?.upstreamKeyName, '密钥一');
  assert.equal(first?.upstreamKeyPrefix, '****one');
  assert.equal(first?.upstreamStatus, 429);
  assert.equal(first?.errorCategory, 'upstream_rate_limited');
  assert.equal(first?.result, 'failed');
  assert.equal(first?.retry, false);
  assert.equal(first?.failover, false);
  assert.equal(second?.upstreamKeyOrdinal, 2);
  assert.equal(second?.upstreamKeyName, '密钥二');
  assert.equal(second?.upstreamKeyPrefix, '****two');
  assert.equal(second?.upstreamStatus, 200);
  assert.equal(second?.result, 'success');
  assert.equal(second?.retry, true);
  assert.equal(second?.failover, false);
  assert.deepEqual(trace.candidates[0]?.attemptIndexes, [1, 2]);
  assert.equal(trace.final.finalUpstreamKeyOrdinal, 2);
  assert.equal(trace.final.finalUpstreamKeyName, '密钥二');
}

test('多上游密钥轮换：同候选 retry=true，密钥序号/名称/前缀与最终密钥正确', async (t) => {
  const h = await createHarness(t, multiKeyHandler, seedMultiKeyUpstream);
  const result = await messagesCall(h);
  assert.equal(result.status, 200, result.text);
  const row = await waitRow(h.db, result.requestId);
  assert.ok(row.trace);
  assertMultiKeyTrace(row.trace);
  assert.equal(row.detail.upstream_key_name, '密钥二');
  assert.equal(row.detail.upstream_attempts, 2);
  assert.equal(row.detail.candidate_index, 1);
});

test('thinking 去字段重试：同候选同密钥两次尝试，首次 400、第二次成功 retry=true', async (t) => {
  const bodies: Array<Record<string, unknown> | null> = [];
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then((body) => {
      bodies.push(body);
      if (body?.thinking) {
        sendJson(res, 400, {
          type: 'error',
          error: { message: 'thinking.type.disabled is not supported for this model' },
        });
        return;
      }
      anthropicOk(res);
    });
  };
  const h = await createHarness(t, handler, (env, port) => {
    const rid = addResource(env, port);
    addAggregate(env, { targets: [chatTarget(rid)] });
  });
  const result = await messagesCall(h);
  assert.equal(result.status, 200, result.text);
  const row = await waitRow(h.db, result.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.attemptsTotal, 2);
  assert.equal(trace.retryCount, 1);
  assert.equal(trace.failoverCount, 0);
  assert.equal(trace.attempts[0]?.upstreamStatus, 400);
  assert.equal(trace.attempts[0]?.errorCategory, 'upstream_rejected');
  assert.equal(trace.attempts[0]?.result, 'failed');
  assert.equal(trace.attempts[0]?.retry, false);
  assert.equal(trace.attempts[1]?.upstreamStatus, 200);
  assert.equal(trace.attempts[1]?.result, 'success');
  assert.equal(trace.attempts[1]?.retry, true);
  assert.equal(trace.attempts[1]?.upstreamKeyOrdinal, trace.attempts[0]?.upstreamKeyOrdinal);
  assert.equal(trace.final.errorCategory, 'none');
  assert.equal(bodies.length, 2);
  assert.ok(bodies[0]?.thinking);
  assert.equal(bodies[1]?.thinking, undefined);
});

test('主备候选切换：候选 1 失败 → 候选 2 成功，failover=true 且候选索引正确', async (t) => {
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then(() => {
      if (req.url?.startsWith('/rA')) {
        sendJson(res, 500, { type: 'error', error: { type: 'api_error', message: 'down' } });
        return;
      }
      anthropicOk(res);
    });
  };
  const h = await createHarness(t, handler, (env, port) => {
    const a = addResource(env, port, { slug: 'res-a', name: '主资源', pathPrefix: '/rA' });
    const b = addResource(env, port, { slug: 'res-b', name: '备资源', pathPrefix: '/rB' });
    addAggregate(env, { targets: [chatTarget(a), chatTarget(b)] });
  });
  const result = await messagesCall(h);
  assert.equal(result.status, 200, result.text);
  const row = await waitRow(h.db, result.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.candidatesTotal, 2);
  assert.equal(trace.attemptsTotal, 2);
  assert.equal(trace.candidates[0]?.resourceName, '主资源');
  assert.equal(trace.candidates[1]?.resourceName, '备资源');
  assert.equal(trace.candidates[0]?.attempted, true);
  assert.equal(trace.candidates[1]?.attempted, true);
  assert.deepEqual(trace.candidates[0]?.attemptIndexes, [1]);
  assert.deepEqual(trace.candidates[1]?.attemptIndexes, [2]);
  assert.equal(trace.attempts[0]?.candidateIndex, 1);
  assert.equal(trace.attempts[0]?.result, 'failed');
  assert.equal(trace.attempts[0]?.failover, false);
  assert.equal(trace.attempts[1]?.candidateIndex, 2);
  assert.equal(trace.attempts[1]?.result, 'success');
  assert.equal(trace.attempts[1]?.retry, false);
  assert.equal(trace.attempts[1]?.failover, true);
  assert.equal(trace.failoverCount, 1);
  assert.equal(trace.retryCount, 0);
  assert.equal(trace.final.finalCandidateIndex, 2);
  assert.equal(trace.final.finalAttemptIndex, 2);
  assert.equal(trace.final.finalResourceName, '备资源');
  assert.equal(row.detail.candidate_index, 2);
  assert.equal(row.detail.upstream_attempts, 2);
  assert.equal(row.detail.resource_slug, 'res-b');
  assert.equal(row.trace?.final.errorCategory, 'none');
});

function failingPrimaryHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  readBody(req).then(() => {
    if (req.url?.startsWith('/rA')) {
      sendJson(res, 500, { type: 'error', error: { type: 'api_error', message: 'down' } });
      return;
    }
    anthropicOk(res);
  });
}

function okMessagesHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  readBody(req).then(() => anthropicOk(res));
}

function seedRegularPair(
  env: { db: PlatformDatabase; key: Buffer },
  port: number,
  mutateB?: boolean,
) {
  const a = addResource(env, port, { slug: 'res-a', name: '常规主', pathPrefix: '/rA' });
  const b = addResource(env, port, { slug: 'res-b', name: '常规备', pathPrefix: '/rB' });
  if (mutateB) {
    env.db
      .prepare('UPDATE resources SET ai_models = ? WHERE id = ?')
      .run(JSON.stringify([chatModel('up-model', ['other-model'])]), b);
  }
  addAggregate(env, {
    slug: SLUG,
    targets: [
      chatTarget(a, 'up-model', { priority: 20 }),
      chatTarget(b, 'up-model', { priority: 10 }),
    ],
    mode: 'regular',
  });
}

test('常规模式按优先级切换候选：候选 2 成功且 failover=true', async (t) => {
  const h = await createHarness(t, failingPrimaryHandler, (env, port) => {
    seedRegularPair(env, port);
  });
  const switched = await messagesCall(h);
  assert.equal(switched.status, 200, switched.text);
  const row = await waitRow(h.db, switched.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.candidatesTotal, 2);
  assert.equal(trace.attemptsTotal, 2);
  assert.equal(trace.candidates[0]?.resourceName, '常规主');
  assert.equal(trace.candidates[1]?.resourceName, '常规备');
  assert.equal(trace.attempts[0]?.candidateIndex, 1);
  assert.equal(trace.attempts[1]?.candidateIndex, 2);
  assert.equal(trace.attempts[1]?.failover, true);
  assert.equal(trace.attempts[1]?.retry, false);
  assert.equal(trace.failoverCount, 1);
  assert.equal(trace.final.finalCandidateIndex, 2);
});

test('常规模式优先级乱序：候选列表按实际路由顺序，尝试候选序号递增且 failover 正确', async (t) => {
  const h = await createHarness(t, failingPrimaryHandler, (env, port) => {
    const high = addResource(env, port, { slug: 'res-high', name: '高优资源', pathPrefix: '/rA' });
    const low = addResource(env, port, { slug: 'res-low', name: '低优资源', pathPrefix: '/rB' });
    addAggregate(env, {
      slug: SLUG,
      targets: [
        chatTarget(low, 'up-model', { priority: 10 }),
        chatTarget(high, 'up-model', { priority: 20 }),
      ],
      mode: 'regular',
    });
  });
  const result = await messagesCall(h);
  assert.equal(result.status, 200, result.text);
  const row = await waitRow(h.db, result.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.candidatesTotal, 2);
  assert.deepEqual(
    trace.candidates.map((item: TestJson) => item.resourceName),
    ['高优资源', '低优资源'],
  );
  assert.deepEqual(
    trace.candidates.map((item: TestJson) => item.priority),
    [20, 10],
  );
  assert.equal(trace.attemptsTotal, 2);
  assert.deepEqual(
    trace.attempts.map((item: TestJson) => item.candidateIndex),
    [1, 2],
  );
  assert.deepEqual(
    trace.attempts.map((item: TestJson) => item.resourceName),
    ['高优资源', '低优资源'],
  );
  assert.deepEqual(
    trace.attempts.map((item: TestJson) => item.failover),
    [false, true],
  );
  assert.equal(trace.failoverCount, 1);
  assert.equal(trace.final.finalCandidateIndex, 2);
});

test('常规模式权重抽样：候选列表与实际尝试顺序一致且候选序号递增', async (t) => {
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then(() => {
      if (req.url?.startsWith('/rB')) {
        sendJson(res, 500, { type: 'error', error: { type: 'api_error', message: 'down' } });
        return;
      }
      anthropicOk(res);
    });
  };
  const h = await createHarness(t, handler, (env, port) => {
    const a = addResource(env, port, { slug: 'res-a', name: '权重资源A', pathPrefix: '/rA' });
    const b = addResource(env, port, { slug: 'res-b', name: '权重资源B', pathPrefix: '/rB' });
    addAggregate(env, {
      slug: SLUG,
      targets: [
        chatTarget(a, 'up-model', { priority: 10, weight: 10 }),
        chatTarget(b, 'up-model', { priority: 10, weight: 10 }),
      ],
      mode: 'regular',
    });
  });
  (h.context.app as TestJson).services.b5a.runtime.state.setRandomSource(() => 0.99);
  const result = await messagesCall(h);
  assert.equal(result.status, 200, result.text);
  const row = await waitRow(h.db, result.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.deepEqual(
    trace.candidates.map((item: TestJson) => item.resourceName),
    ['权重资源B', '权重资源A'],
  );
  assert.equal(trace.attemptsTotal, 2);
  assert.deepEqual(
    trace.attempts.map((item: TestJson) => item.candidateIndex),
    [1, 2],
  );
  assert.deepEqual(
    trace.attempts.map((item: TestJson) => item.resourceName),
    ['权重资源B', '权重资源A'],
  );
  assert.deepEqual(
    trace.attempts.map((item: TestJson) => item.failover),
    [false, true],
  );
  assert.equal(trace.failoverCount, 1);
  assert.equal(trace.final.finalCandidateIndex, 2);
});

test('常规模式跳过候选按实际路由位置保留：高优先级跳过项在前，尝试候选序号正确', async (t) => {
  const h = await createHarness(t, okMessagesHandler, (env, port) => {
    const good = addResource(env, port, { slug: 'res-good', name: '可用资源' });
    addAggregate(env, {
      slug: 'skip-regular',
      targets: [
        {
          resourceId: 999999,
          model: 'ghost',
          mapping: 'ghost',
          type: 'chat',
          priority: 20,
          weight: 10,
        },
        chatTarget(good, 'up-model', { priority: 10 }),
      ],
      mode: 'regular',
    });
  });
  const invalid = await makeCall(h.base, 'skip-regular')('/v1/messages', {
    headers: { 'anthropic-version': '2023-06-01' },
    body: messagesBody(),
  });
  assert.equal(invalid.status, 200, invalid.text);
  const row = await waitRow(h.db, invalid.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.candidatesTotal, 2);
  assert.equal(trace.candidates[0]?.skipReason, 'invalid_config');
  assert.equal(trace.candidates[0]?.attempted, false);
  assert.equal(trace.candidates[1]?.resourceName, '可用资源');
  assert.equal(trace.candidates[1]?.attempted, true);
  assert.equal(trace.attemptsTotal, 1);
  assert.equal(trace.attempts[0]?.candidateIndex, 2);
  assert.equal(trace.final.finalCandidateIndex, 2);
  assert.equal(trace.failoverCount, 0);
});

test('常规模式未命中模型名的候选跳过 other，不计尝试与切换', async (t) => {
  const h = await createHarness(t, okMessagesHandler, (env, port) => {
    seedRegularPair(env, port, true);
    const b = env.db.prepare("SELECT id FROM resources WHERE slug = 'res-b'").get() as {
      id: number;
    };
    env.db
      .prepare('UPDATE resources SET ai_models = ? WHERE id = ?')
      .run(JSON.stringify([chatModel('up-model', ['other-model'])]), b.id);
  });
  const result = await messagesCall(h);
  assert.equal(result.status, 200, result.text);
  const row = await waitRow(h.db, result.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.candidatesTotal, 2);
  assert.equal(trace.candidates[0]?.resourceName, '常规主');
  assert.equal(trace.candidates[0]?.attempted, true);
  assert.equal(trace.candidates[1]?.resourceName, '常规备');
  assert.equal(trace.candidates[1]?.attempted, false);
  assert.equal(trace.candidates[1]?.skipReason, 'other');
  assert.equal(trace.attemptsTotal, 1);
  assert.equal(trace.candidates[0]?.attemptIndexes.length, 1);
  assert.equal(trace.failoverCount, 0);
});

test('跳过候选 invalid_config：按实际路由顺序保留跳过项位置，不计尝试/切换', async (t) => {
  const h = await createHarness(t, okMessagesHandler, (env, port) => {
    const good = addResource(env, port, { slug: 'res-good', name: '可用资源' });
    addAggregate(env, {
      slug: 'skip-config',
      targets: [
        {
          resourceId: 999999,
          model: 'ghost',
          mapping: 'ghost',
          type: 'chat',
          priority: 20,
          weight: 10,
        },
        chatTarget(good),
      ],
    });
  });
  const invalid = await makeCall(h.base, 'skip-config')('/v1/messages', {
    headers: { 'anthropic-version': '2023-06-01' },
    body: messagesBody(),
  });
  assert.equal(invalid.status, 200, invalid.text);
  const row = await waitRow(h.db, invalid.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.candidatesTotal, 2);
  assert.equal(trace.candidates[0]?.skipReason, 'invalid_config');
  assert.equal(trace.candidates[0]?.attempted, false);
  assert.equal(trace.candidates[1]?.resourceName, '可用资源');
  assert.equal(trace.candidates[1]?.attempted, true);
  assert.equal(trace.attemptsTotal, 1);
  assert.equal(trace.attempts[0]?.candidateIndex, 2);
  assert.equal(trace.final.finalCandidateIndex, 2);
  assert.equal(trace.failoverCount, 0);
});

test('跳过候选 cooldown：候选冷却不计尝试与切换', async (t) => {
  const h = await createHarness(t, okMessagesHandler, (env, port) => {
    const cool = addResource(env, port, { slug: 'res-cool', name: '冷却资源' });
    const good = addResource(env, port, { slug: 'res-good', name: '可用资源' });
    addAggregate(env, { targets: [chatTarget(cool), chatTarget(good)] });
  });
  const coolId = Number(
    (h.db.prepare("SELECT id FROM resources WHERE slug = 'res-cool'").get() as { id: number }).id,
  );
  (h.context.app as TestJson).services.b5a.runtime.state.setCooldownUntil(
    coolId,
    Date.now() + 60_000,
  );
  const cooled = await messagesCall(h);
  assert.equal(cooled.status, 200, cooled.text);
  const row = await waitRow(h.db, cooled.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.candidates[0]?.resourceName, '冷却资源');
  assert.equal(trace.candidates[0]?.skipReason, 'cooldown');
  assert.equal(trace.candidates[0]?.attempted, false);
  assert.equal(trace.candidates[1]?.resourceName, '可用资源');
  assert.equal(trace.candidates[1]?.attempted, true);
  assert.equal(trace.attemptsTotal, 1);
  assert.equal(trace.attempts[0]?.candidateIndex, 2);
  assert.equal(trace.final.finalCandidateIndex, 2);
  assert.equal(trace.failoverCount, 0);
});

function countTokensHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  readBody(req).then(() => {
    if (req.url?.includes('count_tokens')) sendJson(res, 200, { input_tokens: 10 });
    else anthropicOk(res);
  });
}

function seedCountTokensWorld(env: { db: PlatformDatabase; key: Buffer }, port: number) {
  const anth = addResource(env, port, { slug: 'res-anth', name: 'Anthropic 资源' });
  const openAi = seedAiResource(env.db, {
    slug: 'res-openai',
    name: 'OpenAI 资源',
    model: 'up-openai',
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${port}`,
    models: [
      chatModel(
        'up-openai',
        ['client-model'],
        [{ name: 'openai', type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      ),
    ],
  } as never);
  seedUpstreamKey(env.db, env.key, openAi, { key: UPSTREAM_KEY, name: '上游主密钥' });
  addAggregate(env, {
    targets: [chatTarget(anth, 'up-model'), chatTarget(openAi, 'up-openai')],
  });
}

test('跳过候选 no_key：无可用上游密钥不计尝试且 final 为 gateway_unavailable', async (t) => {
  const h = await createHarness(t, countTokensHandler, (env, port) => {
    const rid = addResource(env, port);
    addAggregate(env, { targets: [chatTarget(rid)] });
  });
  h.db
    .prepare('UPDATE ai_upstream_keys SET cooldown_until = ? WHERE resource_id = 1')
    .run(new Date(Date.now() + 60_000).toISOString());
  const blocked = await messagesCall(h);
  assert.equal(blocked.status, 503, blocked.text);
  const row = await waitRow(h.db, blocked.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.candidates[0]?.skipReason, 'no_key');
  assert.equal(trace.candidates[0]?.attempted, false);
  assert.equal(trace.attemptsTotal, 0);
  assert.equal(trace.final.errorCategory, 'gateway_unavailable');
  assert.equal(row.detail.attribution.f[1], 'gateway_unavailable');
});

test('count_tokens 收集候选时缺少 anthropic 端点记 no_endpoint', async (t) => {
  const h = await createHarness(t, countTokensHandler, (env, port) => {
    seedCountTokensWorld(env, port);
  });
  const counted = await h.call('/v1/messages/count_tokens', {
    headers: { 'anthropic-version': '2023-06-01' },
    body: messagesBody(),
  });
  assert.equal(counted.status, 200, counted.text);
  const row = await waitRow(h.db, counted.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.candidatesTotal, 2);
  assert.equal(trace.candidates[0]?.resourceName, 'Anthropic 资源');
  assert.equal(trace.candidates[0]?.attempted, true);
  assert.equal(trace.candidates[1]?.resourceName, 'OpenAI 资源');
  assert.equal(trace.candidates[1]?.attempted, false);
  assert.equal(trace.candidates[1]?.skipReason, 'no_endpoint');
  assert.equal(trace.attemptsTotal, 1);
  assert.equal(trace.attempts[0]?.candidateIndex, 1);
  assert.equal(trace.attempts[0]?.endpointType, 'anthropic');
  assert.equal(trace.attempts[0]?.result, 'success');
});

function countTimeoutHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  readBody(req).then(() => {
    if (req.headers['x-api-key'] === 'sk-ct-slow') {
      const timer = setTimeout(() => {
        if (!res.destroyed) sendJson(res, 200, { input_tokens: 1 });
      }, 300);
      res.on('close', () => clearTimeout(timer));
      return;
    }
    sendJson(res, 200, { input_tokens: 10 });
  });
}

test('count_tokens 超时重试下一把密钥：attempt 失败 timeout、重试 retry=true', async (t) => {
  const h = await createHarness(
    t,
    countTimeoutHandler,
    (env, port) => {
      const rid = seedAiResource(env.db, {
        slug: 'att-res',
        name: '归因资源',
        model: 'up-model',
        protocol: 'anthropic',
        baseUrl: `http://127.0.0.1:${port}`,
        models: [chatModel()],
      } as never);
      const slow = seedUpstreamKey(env.db, env.key, rid, {
        key: 'sk-ct-slow',
        name: '慢密钥',
        sort: 0,
      });
      seedUpstreamKey(env.db, env.key, rid, { key: 'sk-ct-fast', name: '快密钥', sort: 1 });
      env.db
        .prepare('UPDATE ai_upstream_keys SET key_prefix = ? WHERE id = ?')
        .run('sk-c****slow', slow);
      addAggregate(env, { targets: [chatTarget(rid)] });
    },
    { times: { countTokens: 60 } },
  );
  const counted = await h.call('/v1/messages/count_tokens', {
    headers: { 'anthropic-version': '2023-06-01' },
    body: messagesBody(),
  });
  assert.equal(counted.status, 200, counted.text);
  const row = await waitRow(h.db, counted.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.attemptsTotal, 2);
  assert.equal(trace.retryCount, 1);
  assert.equal(trace.failoverCount, 0);
  assert.equal(trace.attempts[0]?.upstreamKeyOrdinal, 1);
  assert.equal(trace.attempts[0]?.errorCategory, 'upstream_timeout');
  assert.equal(trace.attempts[0]?.result, 'failed');
  assert.equal(trace.attempts[0]?.retry, false);
  assert.equal(trace.attempts[1]?.upstreamKeyOrdinal, 2);
  assert.equal(trace.attempts[1]?.result, 'success');
  assert.equal(trace.attempts[1]?.retry, true);
  assert.equal(trace.final.finalUpstreamKeyOrdinal, 2);
  assert.equal(trace.final.finalUpstreamKeyName, '快密钥');
  assert.equal(trace.final.errorCategory, 'none');
});

test('流式中途错误：attempt streamError/interrupted，final stream_mid_error 且 responseType=sse', async (t) => {
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then(() => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(
        `event: error\ndata: ${JSON.stringify({
          type: 'error',
          error: { type: 'api_error', message: 'mid stream failure' },
        })}\n\n`,
      );
    });
  };
  const h = await createHarness(t, handler, (env, port) => {
    const rid = addResource(env, port);
    addAggregate(env, { targets: [chatTarget(rid)] });
  });
  const result = await messagesCall(h, { stream: true });
  assert.equal(result.status, 200, result.text);
  const row = await waitRow(h.db, result.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.final.clientStatus, 200);
  assert.equal(trace.final.streamError, true);
  assert.equal(trace.final.errorCategory, 'stream_mid_error');
  assert.equal(trace.final.responseType, 'sse');
  assert.equal(trace.attempts[0]?.result, 'interrupted');
  assert.equal(trace.attempts[0]?.streamError, true);
  assert.equal(trace.attempts[0]?.errorCategory, 'stream_mid_error');
  assert.equal(row.detail.stream_error, true);
});

function setDefaultKeyBudget(
  db: { prepare(sql: string): { run(...params: unknown[]): unknown } },
  budget: Record<string, unknown> | null,
): void {
  db.prepare(
    'UPDATE aggregate_access_keys SET budget_json = ? WHERE id = (SELECT MIN(id) FROM aggregate_access_keys)',
  ).run(budget ? JSON.stringify(budget) : null);
}

function defaultKeyId(db: {
  prepare(sql: string): { get(...params: unknown[]): unknown };
}): number {
  return Number(
    (db.prepare('SELECT MIN(id) AS id FROM aggregate_access_keys').get() as { id: number }).id,
  );
}

test('预算 429 与配额 429：无候选/尝试，final 显式 gateway_budget/gateway_quota', async (t) => {
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then(() => {
      anthropicOk(res);
    });
  };
  const h = await createHarness(t, handler, (env, port) => {
    const rid = addResource(env, port);
    addAggregate(env, { targets: [chatTarget(rid)] });
  });
  setDefaultKeyBudget(h.db, {
    enabled: true,
    dailyTokens: 0,
    monthlyTokens: null,
    dailyCost: null,
    monthlyCost: null,
    softPercent: 80,
    hardAction: 'reject',
  });
  const budget = await messagesCall(h);
  assert.equal(budget.status, 429, budget.text);
  const budgetRow = await waitRow(h.db, budget.requestId);
  const budgetTrace = budgetRow.trace;
  assert.ok(budgetTrace);
  assert.equal(budgetTrace.final.clientStatus, 429);
  assert.equal(budgetTrace.final.errorCategory, 'gateway_budget');
  assert.equal(budgetTrace.candidatesTotal, 0);
  assert.equal(budgetTrace.attemptsTotal, 0);
  assert.deepEqual(budgetTrace.candidates, []);
  assert.deepEqual(budgetTrace.attempts, []);
  assert.equal(budgetTrace.final.finalCandidateIndex, null);
  assert.equal(budgetTrace.final.finalAttemptIndex, null);
  assert.equal(budgetRow.detail.attribution.f[1], 'gateway_budget');

  setDefaultKeyBudget(h.db, null);
  const keyId = defaultKeyId(h.db);
  const quotaPatch = await h.admin('PATCH', `/api/v1/aggregates/1/keys/${keyId}`, {
    quota: { enabled: true, rpm: 1, tpm: null, concurrency: null },
  });
  assert.equal(quotaPatch.status, 200, quotaPatch.payload);
  assert.equal((await messagesCall(h)).status, 200);
  const limited = await messagesCall(h);
  assert.equal(limited.status, 429, limited.text);
  assert.equal(limited.json.error.code, 'ai_rpm_exceeded');
  const quotaRow = await waitRow(h.db, limited.requestId);
  assert.equal(quotaRow.trace?.final.errorCategory, 'gateway_quota');
  assert.equal(quotaRow.trace?.candidatesTotal, 0);
  assert.equal(quotaRow.trace?.attemptsTotal, 0);
});

test('count_tokens 与非对话入口归因字段：候选/尝试/最终齐全', async (t) => {
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then(() => {
      if (req.url === '/v1/messages/count_tokens') sendJson(res, 200, { input_tokens: 11 });
      else if (req.url === '/v1/embeddings') embeddingsOk(res);
      else anthropicOk(res);
    });
  };
  const h = await createHarness(t, handler, (env, port) => {
    const rid = addResource(env, port, { models: [chatModel(), embedModel()] });
    addAggregate(env, {
      targets: [chatTarget(rid), chatTarget(rid, 'embed-up', { type: 'embedding' })],
    });
  });
  const counted = await h.call('/v1/messages/count_tokens', {
    headers: { 'anthropic-version': '2023-06-01' },
    body: messagesBody(),
  });
  assert.equal(counted.status, 200, counted.text);
  const countRow = await waitRow(h.db, counted.requestId);
  const countTrace = countRow.trace;
  assert.ok(countTrace);
  assert.equal(countTrace.candidatesTotal, 1);
  assert.equal(countTrace.attemptsTotal, 1);
  assert.equal(countTrace.attempts[0]?.endpointType, 'anthropic');
  assert.equal(countTrace.attempts[0]?.protocol, 'anthropic');
  assert.equal(countTrace.final.finalModel, 'client-model');
  assert.equal(countTrace.final.finalUpstreamModel, 'up-model');
  assert.equal(countTrace.final.responseType, 'json');
  assert.equal(countTrace.final.errorCategory, 'none');

  const embedded = await h.call('/v1/embeddings', {
    body: { model: 'embed-model', input: 'hello' },
  });
  assert.equal(embedded.status, 200, embedded.text);
  const embedRow = await waitRow(h.db, embedded.requestId);
  const embedTrace = embedRow.trace;
  assert.ok(embedTrace);
  assert.equal(embedTrace.candidates[0]?.modelType, 'embedding');
  assert.equal(embedTrace.attempts[0]?.endpointType, 'embeddings');
  assert.equal(embedTrace.attempts[0]?.protocol, 'openai');
  assert.equal(embedTrace.attempts[0]?.result, 'success');
  assert.equal(embedTrace.final.finalUpstreamModel, 'embed-up');
  assert.equal(embedTrace.final.responseType, 'json');
  assert.equal(embedTrace.final.errorCategory, 'none');
});

test('上游 auth=none：attempt 密钥序号 0、id null、名称/前缀为空', async (t) => {
  const h = await createHarness(t, okMessagesHandler, (env, port) => {
    const rid = addResource(env, port);
    env.db.prepare("UPDATE resources SET ai_auth = 'none' WHERE id = ?").run(rid);
    env.db.prepare('DELETE FROM ai_upstream_keys WHERE resource_id = ?').run(rid);
    addAggregate(env, { targets: [chatTarget(rid)] });
  });
  const result = await messagesCall(h);
  assert.equal(result.status, 200, result.text);
  const row = await waitRow(h.db, result.requestId);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.attempts[0]?.upstreamKeyOrdinal, 0);
  assert.equal(trace.attempts[0]?.upstreamKeyId, null);
  assert.equal(trace.attempts[0]?.upstreamKeyName, '');
  assert.equal(trace.attempts[0]?.upstreamKeyPrefix, '');
  assert.equal(trace.final.finalUpstreamKeyOrdinal, 0);
  assert.equal(trace.final.finalUpstreamKeyId, null);
  assert.equal(row.detail.upstream_key_id, 0);
});

test('51 候选真实 HTTP：截断到 50、truncated=true、总数真实、detail ≤8000 合法 JSON', async (t) => {
  const models = Array.from({ length: 51 }, (_, index) => chatModel(`up-model-${index + 1}`));
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then(() => {
      anthropicOk(res);
    });
  };
  const h = await createHarness(t, handler, (env, port) => {
    const rid = addResource(env, port, { models });
    const targets = models.map((_, index) =>
      chatTarget(rid, `up-model-${index + 1}`, { priority: 10 }),
    );
    addAggregate(env, { targets });
  });
  const result = await messagesCall(h);
  assert.equal(result.status, 200, result.text);
  const row = await waitRow(h.db, result.requestId);
  assert.ok(row.raw.length <= 8000, `detail len=${row.raw.length}`);
  assert.equal(row.raw.includes('"summary":"明细过长'), false);
  assert.ok(row.detail.attribution);
  const stored = row.detail.attribution;
  assert.equal(stored.ct, 51);
  assert.equal(stored.at, 1);
  assert.equal(stored.t, 1);
  assert.equal(stored.c.length, 50);
  assert.equal(stored.c[0][0], 1);
  assert.equal(stored.c[49][0], 50);
  assert.equal(stored.a.length, 1);
  const trace = decodeAttribution(stored);
  assert.ok(trace);
  assert.equal(trace.candidatesTotal, 51);
  assert.equal(trace.attemptsTotal, 1);
  assert.equal(trace.truncated, true);
  assert.equal(trace.final.finalCandidateIndex, 1);
  assert.equal(trace.final.finalAttemptIndex, 1);
});

test('敏感合成串（正文/头/URL 凭据/上游报文/密钥明文）不进入 detail/DB', async (t) => {
  const bodySentinel = 'SENSITIVE-PROMPT-TOOL-CANARY';
  const headerSentinel = 'SENSITIVE-AUTH-COOKIE-CANARY';
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then(() => {
      sendJson(res, 500, {
        type: 'error',
        error: {
          type: 'api_error',
          message: `${headerSentinel} Bearer ${bodySentinel} https://user:pass@upstream.example.test/path?token=${UPSTREAM_KEY}`,
        },
      });
    });
  };
  const h = await createHarness(t, handler, (env, port) => {
    const rid = addResource(env, port);
    addAggregate(env, { targets: [chatTarget(rid)] });
  });
  const result = await h.call('/v1/messages', {
    headers: {
      'anthropic-version': '2023-06-01',
      authorization: `Bearer ${headerSentinel}`,
      cookie: `session=${headerSentinel}`,
    },
    body: messagesBody({
      system: bodySentinel,
      messages: [{ role: 'user', content: bodySentinel }],
      tools: [{ name: 'probe', description: bodySentinel, input_schema: { type: 'object' } }],
    }),
  });
  assert.equal(result.status, 502, result.text);
  const row = await waitRow(h.db, result.requestId);
  const all = (h.db.prepare('SELECT detail FROM access_logs').all() as Array<{ detail: string }>)
    .map((item) => item.detail)
    .join('\n');
  for (const secret of [
    bodySentinel,
    headerSentinel,
    UPSTREAM_KEY,
    'user:pass',
    'upstream.example.test',
    'password',
  ]) {
    assert.equal(row.raw.includes(secret), false, `detail 不得含 ${secret}`);
    assert.equal(all.includes(secret), false, `DB detail 不得含 ${secret}`);
  }
  assert.equal(row.raw.includes('"error"'), true);
  assert.equal(row.detail.attribution.a[0][14], 'upstream_unavailable');
  assert.equal(row.detail.attribution.a[0][13], 500);
});

test('客户端 499：归因 final client_abort/499，响应类型 sse 且既有 abort_* 键不变', async (t) => {
  const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
    readBody(req).then(() => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.flushHeaders?.();
      const timer = setTimeout(() => {
        if (!res.destroyed) res.end();
      }, 300);
      res.on('close', () => clearTimeout(timer));
    });
  };
  const h = await createHarness(t, handler, (env, port) => {
    const rid = addResource(env, port);
    addAggregate(env, { targets: [chatTarget(rid)] });
  });
  const controller = new AbortController();
  const response = await fetch(`${h.base}/ai/${SLUG}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': TOKEN,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(messagesBody({ stream: true })),
    signal: controller.signal,
  });
  const requestId = response.headers.get('request-id') || '';
  controller.abort();
  try {
    await response.body?.cancel();
  } catch {
    /* 已中断 */
  }
  const row = await waitRow(h.db, requestId);
  assert.equal(row.status, 499);
  assert.equal(row.detail.abort_stage, 'streaming');
  assert.equal(row.detail.abort_upstream_status, 200);
  assert.equal(row.detail.abort_upstream_attempts, 1);
  assert.equal(row.detail.abort_candidate_index, 1);
  assert.equal(Object.keys(row.detail).filter((key) => key.startsWith('abort_')).length, 4);
  assert.equal(Object.hasOwn(row.detail, 'candidate_index'), false);
  assert.equal(Object.hasOwn(row.detail, 'upstream_attempts'), false);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.final.clientStatus, 499);
  assert.equal(trace.final.errorCategory, 'client_abort');
  assert.equal(trace.final.abortStage, 'streaming');
  assert.equal(trace.final.responseType, 'sse');
  assert.equal(trace.attempts[0]?.result, 'interrupted');
  assert.equal(trace.attempts[0]?.errorCategory, 'client_abort');
});

function slowHeaderHandler(req: http.IncomingMessage, res: http.ServerResponse) {
  req.resume();
  const timer = setTimeout(() => {
    if (!res.destroyed) res.end();
  }, 5_000);
  res.on('close', () => clearTimeout(timer));
}

async function waitAbortedAiLog(db: PlatformDatabase) {
  for (let index = 0; index < 80; index += 1) {
    const raw = db
      .prepare(
        "SELECT status, detail FROM access_logs WHERE kind = 'ai' AND status = 499 ORDER BY id DESC LIMIT 1",
      )
      .get() as { status: number; detail: string } | undefined;
    if (raw) {
      const detail = JSON.parse(raw.detail) as Record<string, TestJson>;
      return {
        status: Number(raw.status),
        detail,
        trace: detail.attribution ? decodeAttribution(detail.attribution) : null,
      };
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('未找到 499 归因日志');
}

test('客户端在响应头前断开（499 等头阶段）：attempt interrupted/client_abort 且耗时真实', async (t) => {
  const h = await createHarness(t, slowHeaderHandler, (env, port) => {
    const rid = addResource(env, port);
    addAggregate(env, { targets: [chatTarget(rid)] });
  });
  const controller = new AbortController();
  const startedAt = Date.now();
  const pending = fetch(`${h.base}/ai/${SLUG}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': TOKEN,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(messagesBody({ stream: true })),
    signal: controller.signal,
  });
  pending.catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 250));
  controller.abort();
  await pending.catch(() => undefined);
  const elapsed = Date.now() - startedAt;
  const row = await waitAbortedAiLog(h.db);
  assert.equal(row.status, 499);
  assert.equal(row.detail.abort_stage, 'awaiting_upstream_headers');
  assert.equal(row.detail.abort_upstream_status, 0);
  assert.equal(row.detail.abort_upstream_attempts, 1);
  assert.equal(row.detail.abort_candidate_index, 1);
  assert.equal(Object.keys(row.detail).filter((key) => key.startsWith('abort_')).length, 4);
  const trace = row.trace;
  assert.ok(trace);
  assert.equal(trace.final.clientStatus, 499);
  assert.equal(trace.final.errorCategory, 'client_abort');
  assert.equal(trace.final.finalCandidateIndex, 1);
  assert.equal(trace.final.finalAttemptIndex, 1);
  assert.equal(trace.final.responseType, '');
  const attempt = trace.attempts[0];
  assert.equal(attempt?.result, 'interrupted');
  assert.equal(attempt?.errorCategory, 'client_abort');
  assert.equal(attempt?.upstreamStatus, 0);
  assert.ok((attempt?.durationMs || 0) >= 100);
  assert.ok((attempt?.durationMs || 0) <= elapsed + 500);
});

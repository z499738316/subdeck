/*
 * 访问密钥归属标识（AC-07 网关侧）：detail.access_key_id/name/mask、计入范围、
 * 失败/499/预算与配额 429 归属、改名/轮换/删除与排除面；仅假上游与临时 DATA_DIR。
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
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type TestJson = any;

const TOKEN = 'attr-token-alpha-0001';
const SLUG = 'attr-agg';
const SECRET_SENTINEL = 'ATTR-SENTINEL-BODY-TOOL';
const UPSTREAM_SECRET = 'sk-attr-upstream-secret-value';

type AdminCall = (
  method: string,
  url: string,
  body?: unknown,
) => Promise<{ status: number; payload: string; json: TestJson }>;
type CallOptions = {
  token?: string;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  rawUrl?: string;
};
type CallResult = {
  status: number;
  headers: Headers;
  text: string;
  json: TestJson;
  requestId: string;
};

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

function streamDelayBody(res: http.ServerResponse) {
  const timer = setTimeout(() => {
    if (res.destroyed) return;
    res.write(
      `event: message_start\ndata: ${JSON.stringify({
        type: 'message_start',
        message: {
          id: 'msg_attr',
          type: 'message',
          role: 'assistant',
          model: 'kb-up-model',
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: 7, output_tokens: 0 },
        },
      })}\n\n`,
    );
    res.end(
      `event: message_delta\ndata: ${JSON.stringify({
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 3 },
      })}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`,
    );
  }, 200);
  res.on('close', () => clearTimeout(timer));
}

function replyEmbeddings(res: http.ServerResponse) {
  sendJson(res, 200, {
    object: 'list',
    model: 'embed-up',
    data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
    usage: { prompt_tokens: 3, total_tokens: 3 },
  });
}

function replyChat(res: http.ServerResponse) {
  sendJson(res, 200, {
    id: 'chatcmpl-attr',
    object: 'chat.completion',
    model: 'kb-up-model',
    choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 7, completion_tokens: 3 },
  });
}

function replyMessages(state: { mode: string }, res: http.ServerResponse, body: TestJson) {
  if (state.mode === 'fail500') {
    sendJson(res, 500, {
      type: 'error',
      error: {
        type: 'api_error',
        message: `${SECRET_SENTINEL} https://user:pass@upstream.test/path?token=${UPSTREAM_SECRET}`,
      },
    });
    return;
  }
  if (body?.stream === true) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.flushHeaders?.();
    streamDelayBody(res);
    return;
  }
  sendJson(res, 200, {
    id: 'msg_attr',
    type: 'message',
    role: 'assistant',
    model: 'kb-up-model',
    content: [{ type: 'text', text: 'ok' }],
    stop_reason: 'end_turn',
    usage: { input_tokens: 7, output_tokens: 3 },
  });
}

function handleUpstream(
  state: { mode: string; calls: number },
  req: http.IncomingMessage,
  res: http.ServerResponse,
  raw: string,
) {
  state.calls += 1;
  let body: TestJson;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = null;
  }
  if (req.url === '/v1/messages/count_tokens') return sendJson(res, 200, { input_tokens: 10 });
  if (req.url === '/v1/embeddings') return replyEmbeddings(res);
  if (req.url === '/v1/chat/completions') return replyChat(res);
  if (req.url === '/v1/messages') return replyMessages(state, res, body);
  sendJson(res, 404, { error: { message: 'not found' } });
}

function makeUpstream(state: { mode: string; calls: number }) {
  return (req: http.IncomingMessage, res: http.ServerResponse) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => handleUpstream(state, req, res, raw));
  };
}

function modelRows() {
  return [
    {
      model: 'kb-up-model',
      mappings: ['kb-model'],
      enabled: true,
      weight: 10,
      type: 'chat',
      typeConfig: {},
      limits: {},
      endpoints: [
        { name: 'openai', type: 'openai', path: '/v1/chat/completions', method: 'POST' },
        { name: 'messages', type: 'anthropic', path: '/v1/messages', method: 'POST' },
      ],
    },
    {
      model: 'embed-up',
      mappings: ['embed-model'],
      enabled: true,
      weight: 10,
      type: 'embedding',
      typeConfig: {},
      limits: {},
      endpoints: [{ name: 'emb', type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
    },
  ];
}

function seedWorld(env: TestJson, port: number) {
  const rid = seedAiResource(env.db, {
    slug: 'attr-res',
    name: '归属资源',
    model: 'kb-up-model',
    protocol: 'openai',
    baseUrl: `http://127.0.0.1:${port}`,
    models: modelRows(),
  } as never);
  seedUpstreamKey(env.db, env.key, rid, { key: UPSTREAM_SECRET, name: 'attr-up' });
  return seedAiAggregate(env.db, {
    slug: SLUG,
    name: '归属聚合',
    token: TOKEN,
    targets: [
      {
        resourceId: rid,
        model: 'kb-up-model',
        mapping: 'kb-model',
        type: 'chat',
        priority: 10,
        weight: 10,
      },
      {
        resourceId: rid,
        model: 'embed-up',
        mapping: 'embed-model',
        type: 'embedding',
        priority: 10,
        weight: 10,
      },
    ],
  } as never);
}

async function setup(t: TestContext) {
  const state = { mode: 'ok', calls: 0 };
  const upstream = http.createServer(makeUpstream(state));
  const port = await listen(upstream);
  const context = await createB5aApp({
    withAdmin: true,
    fetchImpl: createLoopbackFetch().fetchImpl,
    seed: (env: TestJson) => seedWorld(env, port),
  } as never);
  t.after(async () => {
    upstream.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.close(resolve));
  });
  const base = await context.listen();
  const admin = makeAdmin(context as never);
  const agg = context.db.prepare('SELECT id FROM aggregates WHERE slug = ?').get(SLUG) as {
    id: number;
  };
  const call = async (pathname: string, options: CallOptions = {}): Promise<CallResult> => {
    const headers: Record<string, string> = { ...options.headers };
    const token = options.token === undefined ? TOKEN : options.token;
    if (token) headers['x-api-key'] = token;
    if (options.body !== undefined) headers['content-type'] = 'application/json';
    const response = await fetch(`${base}/ai/${SLUG}${pathname}`, {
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
      headers: response.headers,
      text,
      json,
      requestId: response.headers.get('request-id') || '',
    };
  };
  return { context, db: context.db, base, admin, call, state, aggregateId: Number(agg.id) };
}

async function waitRow(db: PlatformDatabase, requestId: string) {
  assert.ok(requestId, '响应应携带 request-id');
  for (let index = 0; index < 60; index += 1) {
    const row = db
      .prepare(
        "SELECT * FROM access_logs WHERE kind = 'ai' AND request_id = ? ORDER BY id DESC LIMIT 1",
      )
      .get(requestId) as { status: number; detail: string } | undefined;
    if (row)
      return {
        status: Number(row.status),
        detail: JSON.parse(row.detail) as Record<string, TestJson>,
        raw: row.detail,
      };
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`未找到访问日志 request_id=${requestId}`);
}

function resetCooldown(h: { db: PlatformDatabase; context: TestJson }) {
  h.db
    .prepare(
      "UPDATE ai_upstream_keys SET cooldown_until = NULL, failure_count = 0, last_error_code = ''",
    )
    .run();
  const runtime = h.context.app?.services?.b5a?.runtime;
  runtime?.state?.reset?.();
}

function keyRequestCount(db: PlatformDatabase, keyId: number) {
  const row = db
    .prepare('SELECT request_count FROM aggregate_access_keys WHERE id = ?')
    .get(keyId) as { request_count: number } | undefined;
  return Number(row?.request_count || 0);
}

function defaultKeyId(db: PlatformDatabase) {
  const row = db
    .prepare('SELECT id FROM aggregate_access_keys WHERE is_legacy = 1 LIMIT 1')
    .get() as { id: number } | undefined;
  assert.ok(row);
  return Number(row.id);
}

async function assertAttributionCovered(
  h: Awaited<ReturnType<typeof setup>>,
  id: number,
  token: string,
) {
  const key = (await h.admin('GET', `/api/v1/aggregates/${h.aggregateId}/keys`)).json.data.find(
    (item: { id: number }) => item.id === id,
  );
  const mask = `****${token.slice(-4)}`;
  const chat = await h.call('/v1/chat/completions', {
    token,
    body: { model: 'kb-model', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(chat.status, 200, chat.text);
  const chatRow = await waitRow(h.db, chat.requestId);
  assert.equal(chatRow.detail.access_key_id, id);
  assert.equal(chatRow.detail.access_key_name, key.name);
  assert.equal(chatRow.detail.access_key_mask, mask);
  assert.ok(chatRow.detail.attribution);
  const messages = await h.call('/v1/messages', {
    token,
    headers: { 'anthropic-version': '2023-06-01' },
    body: { model: 'kb-model', max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(messages.status, 200, messages.text);
  const messagesRow = await waitRow(h.db, messages.requestId);
  assert.equal(messagesRow.detail.access_key_id, id);
  assert.equal(messagesRow.detail.access_key_name, key.name);
  assert.equal(messagesRow.detail.access_key_mask, mask);
  assert.ok(messagesRow.detail.attribution);
  const embedded = await h.call('/v1/embeddings', {
    token,
    body: { model: 'embed-model', input: 'hello' },
  });
  assert.equal(embedded.status, 200, embedded.text);
  const embedRow = await waitRow(h.db, embedded.requestId);
  assert.equal(embedRow.detail.access_key_id, id);
  assert.equal(embedRow.detail.access_key_mask, mask);
  assert.equal(embedRow.detail.attribution.a[0][7], 'embeddings');
  assert.equal(embedRow.detail.attribution.a[0][8], 'openai');
  assert.equal(embedRow.detail.attribution.f[1], 'none');
  const counted = await h.call('/v1/messages/count_tokens', {
    token,
    headers: { 'anthropic-version': '2023-06-01' },
    body: { model: 'kb-model', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(counted.status, 200, counted.text);
  const countRow = await waitRow(h.db, counted.requestId);
  assert.equal(countRow.detail.access_key_id, id);
  assert.equal(countRow.detail.access_key_mask, mask);
  assert.equal(countRow.detail.attribution.a[0][7], 'anthropic');
  assert.equal(countRow.detail.attribution.a[0][8], 'anthropic');
  assert.equal(countRow.detail.attribution.f[1], 'none');
  return { key, mask, countRow, embedRow };
}

test('chat/messages/非对话/count_tokens 记录密钥归属与掩码，无明文/密文/digest', async (t) => {
  const h = await setup(t);
  const value = 'ZxywSECRETVALUE1234567890abcd';
  const created = await h.admin('POST', `/api/v1/aggregates/${h.aggregateId}/keys`, {
    name: '多端密钥',
    value,
  });
  assert.equal(created.status, 201, created.payload);
  const id = Number(created.json.data.key.id);
  const secret = created.json.data.secret as string;
  assert.equal(created.json.data.key.mask, 'Zxyw****abcd');
  const covered = await assertAttributionCovered(h, id, secret);
  assert.equal(covered.mask, '****abcd');
  assert.equal(covered.countRow.detail.access_key_mask, '****abcd');
  const rawKeys = h.db
    .prepare('SELECT key_cipher, key_digest FROM aggregate_access_keys WHERE id = ?')
    .get(id) as {
    key_cipher: string;
    key_digest: string;
  };
  const allDetails = h.db.prepare('SELECT detail FROM access_logs').all() as Array<{
    detail: string;
  }>;
  const joined = allDetails.map((row) => row.detail).join('\n');
  for (const secretText of [value, secret, rawKeys.key_cipher, rawKeys.key_digest, 'Zxyw']) {
    assert.equal(
      joined.includes(secretText),
      false,
      '日志 detail 不得含密钥明文/密文/digest/前 4 位',
    );
  }
  assert.equal(keyRequestCount(h.db, id), 4);
});

test('改名/轮换保留同一密钥 id 与计数，删除后新密钥为新 id 且历史保留', async (t) => {
  const h = await setup(t);
  const value = 'RenameVALUE1234567890abcdef';
  const created = await h.admin('POST', `/api/v1/aggregates/${h.aggregateId}/keys`, {
    name: '设备A',
    value,
  });
  const id = Number(created.json.data.key.id);
  const firstSecret = created.json.data.secret as string;
  const send = (token: string) =>
    h.call('/v1/chat/completions', {
      token,
      body: { model: 'kb-model', messages: [{ role: 'user', content: 'hi' }] },
    });
  const first = await send(firstSecret);
  assert.equal(first.status, 200, first.text);
  const row1 = await waitRow(h.db, first.requestId);
  assert.equal(row1.detail.access_key_id, id);
  assert.equal(row1.detail.access_key_name, '设备A');
  assert.equal(row1.detail.access_key_mask, '****cdef');
  const renamed = await h.admin('PATCH', `/api/v1/aggregates/${h.aggregateId}/keys/${id}`, {
    name: '设备B',
  });
  assert.equal(renamed.status, 200, renamed.payload);
  const second = await send(firstSecret);
  const row2 = await waitRow(h.db, second.requestId);
  assert.equal(row2.detail.access_key_id, id);
  assert.equal(row2.detail.access_key_name, '设备B');
  assert.equal(row2.detail.access_key_mask, '****cdef');
  const rotated = await h.admin(
    'POST',
    `/api/v1/aggregates/${h.aggregateId}/keys/${id}/rotate`,
    {},
  );
  assert.equal(rotated.status, 200, rotated.payload);
  assert.equal(Number(rotated.json.data.key.id), id);
  const rotatedSecret = rotated.json.data.secret as string;
  const third = await send(rotatedSecret);
  assert.equal(third.status, 200, third.text);
  const row3 = await waitRow(h.db, third.requestId);
  assert.equal(row3.detail.access_key_id, id);
  assert.equal(row3.detail.access_key_name, '设备B');
  assert.equal(row3.detail.access_key_mask, `****${rotatedSecret.slice(-4)}`);
  assert.equal(keyRequestCount(h.db, id), 3);
  const removed = await h.admin('DELETE', `/api/v1/aggregates/${h.aggregateId}/keys/${id}`);
  assert.ok([200, 204].includes(removed.status), removed.payload);
  const fresh = await h.admin('POST', `/api/v1/aggregates/${h.aggregateId}/keys`, {
    name: '设备C',
  });
  const freshId = Number(fresh.json.data.key.id);
  assert.ok(freshId > id);
  const fourth = await send(fresh.json.data.secret);
  const row4 = await waitRow(h.db, fourth.requestId);
  assert.equal(row4.detail.access_key_id, freshId);
  assert.equal(row4.detail.access_key_name, '设备C');
  assert.equal(keyRequestCount(h.db, freshId), 1);
  const oldRow = await waitRow(h.db, first.requestId);
  assert.equal(oldRow.detail.access_key_id, id);
  assert.equal(oldRow.detail.access_key_name, '设备A');
});

async function assertFailureAttribution(h: Awaited<ReturnType<typeof setup>>, keyId: number) {
  h.state.mode = 'fail500';
  const failed = await h.call('/v1/messages', {
    headers: { 'anthropic-version': '2023-06-01' },
    body: {
      model: 'kb-model',
      max_tokens: 32,
      messages: [{ role: 'user', content: SECRET_SENTINEL }],
    },
  });
  assert.equal(failed.status, 502, failed.text);
  const failedRow = await waitRow(h.db, failed.requestId);
  assert.equal(failedRow.detail.access_key_id, keyId);
  assert.equal(failedRow.detail.access_key_mask, '****0001');
  assert.equal(failedRow.detail.attribution.f[1], 'upstream_unavailable');
  assert.equal(failedRow.raw.includes(SECRET_SENTINEL), false);
  assert.equal(failedRow.raw.includes(UPSTREAM_SECRET), false);
  assert.equal(failedRow.raw.includes('user:pass'), false);
  h.state.mode = 'ok';
  resetCooldown(h);
}

async function assertAbortAttribution(h: Awaited<ReturnType<typeof setup>>, keyId: number) {
  const controller = new AbortController();
  const streamRes = await fetch(`${h.base}/ai/${SLUG}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': TOKEN,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'kb-model',
      max_tokens: 32,
      stream: true,
      messages: [{ role: 'user', content: 'hi' }],
    }),
    signal: controller.signal,
  });
  const abortRequestId = streamRes.headers.get('request-id') || '';
  controller.abort();
  try {
    await streamRes.body?.cancel();
  } catch {
    /* 已中断 */
  }
  const abortRow = await waitRow(h.db, abortRequestId);
  assert.equal(abortRow.status, 499);
  assert.equal(abortRow.detail.access_key_id, keyId);
  assert.equal(abortRow.detail.access_key_mask, '****0001');
  assert.equal(abortRow.detail.abort_stage, 'streaming');
  assert.equal(abortRow.detail.abort_upstream_attempts, 1);
  assert.equal(abortRow.detail.attribution.f[0], 499);
  assert.equal(abortRow.detail.attribution.f[1], 'client_abort');
  assert.equal(abortRow.detail.attribution.f[21], 'sse');
  assert.equal(Object.hasOwn(abortRow.detail, 'candidate_index'), false);
  assert.equal(Object.hasOwn(abortRow.detail, 'upstream_attempts'), false);
}

async function assertBudgetRejectAttribution(h: Awaited<ReturnType<typeof setup>>, keyId: number) {
  h.db.prepare('UPDATE aggregate_access_keys SET budget_json = ? WHERE id = ?').run(
    JSON.stringify({
      enabled: true,
      dailyTokens: 0,
      monthlyTokens: null,
      dailyCost: null,
      monthlyCost: null,
      softPercent: 80,
      hardAction: 'reject',
    }),
    keyId,
  );
  const budget = await h.call('/v1/chat/completions', {
    body: { model: 'kb-model', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(budget.status, 429, budget.text);
  const budgetRow = await waitRow(h.db, budget.requestId);
  assert.equal(budgetRow.detail.access_key_id, keyId);
  assert.equal(budgetRow.detail.attribution.f[1], 'gateway_budget');
  h.db.prepare('UPDATE aggregate_access_keys SET budget_json = NULL WHERE id = ?').run(keyId);
}

async function assertQuotaRejectAttribution(h: Awaited<ReturnType<typeof setup>>, keyId: number) {
  const quotaRes = await h.admin('PATCH', `/api/v1/aggregates/${h.aggregateId}/keys/${keyId}`, {
    quota: { enabled: true, rpm: 1, tpm: null, concurrency: null },
  });
  assert.equal(quotaRes.status, 200, quotaRes.payload);
  const ok = await h.call('/v1/chat/completions', {
    body: { model: 'kb-model', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(ok.status, 200, ok.text);
  const limited = await h.call('/v1/chat/completions', {
    body: { model: 'kb-model', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(limited.status, 429, limited.text);
  assert.equal(limited.json.error.code, 'ai_rpm_exceeded');
  const quotaRow = await waitRow(h.db, limited.requestId);
  assert.equal(quotaRow.detail.access_key_id, keyId);
  assert.equal(quotaRow.detail.attribution.f[1], 'gateway_quota');
}

test('失败/499/预算 429/配额 429 仍写密钥归属与归因', async (t) => {
  const h = await setup(t);
  const keyId = defaultKeyId(h.db);
  await assertFailureAttribution(h, keyId);
  await assertAbortAttribution(h, keyId);
  await assertBudgetRejectAttribution(h, keyId);
  await assertQuotaRejectAttribution(h, keyId);
});

test('探活/OPTIONS/models/视频查询下载/鉴权失败/未知聚合不写密钥归属与归因', async (t) => {
  const h = await setup(t);
  const countLogs = () =>
    Number((h.db.prepare('SELECT COUNT(*) AS n FROM access_logs').get() as { n: number }).n);
  const probe = await fetch(`${h.base}/ai/${SLUG}/api/hello`, { headers: { 'x-api-key': TOKEN } });
  assert.equal(probe.status, 200);
  const probeRow = await waitRow(h.db, probe.headers.get('request-id') || '');
  assert.equal(probeRow.detail.access_key_id, undefined);
  assert.equal(probeRow.detail.attribution, undefined);
  const beforeOptions = countLogs();
  const options = await fetch(`${h.base}/ai/${SLUG}/v1/messages`, { method: 'OPTIONS' });
  assert.equal(options.status, 204);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(countLogs(), beforeOptions, 'OPTIONS 不写日志');
  const models = await h.call('/v1/models');
  assert.equal(models.status, 200, models.text);
  const modelsRow = await waitRow(h.db, models.requestId);
  assert.equal(modelsRow.detail.access_key_id, undefined);
  assert.equal(modelsRow.detail.attribution, undefined);
  for (const pathname of ['/v1/videos/token-x', '/v1/videos/token-x/content']) {
    const video = await h.call(pathname);
    assert.equal(video.status, 404, video.text);
    const videoRow = await waitRow(h.db, video.requestId);
    assert.equal(videoRow.detail.access_key_id, undefined);
    assert.equal(videoRow.detail.attribution, undefined);
  }
  const unauthorized = await h.call('/v1/messages', {
    token: 'wrong-token',
    headers: { 'anthropic-version': '2023-06-01' },
    body: { model: 'kb-model', max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(unauthorized.status, 401, unauthorized.text);
  const unauthorizedRow = await waitRow(h.db, unauthorized.requestId);
  assert.equal(unauthorizedRow.detail.access_key_id, undefined);
  assert.equal(unauthorizedRow.detail.attribution, undefined);
  const unknown = await fetch(`${h.base}/ai/missing-agg-xyz/v1/messages`, {
    method: 'POST',
    headers: { 'x-api-key': TOKEN, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'kb-model',
      max_tokens: 32,
      messages: [{ role: 'user', content: 'hi' }],
    }),
  });
  assert.equal(unknown.status, 404);
  const unknownRow = await waitRow(h.db, unknown.headers.get('request-id') || '');
  assert.equal(unknownRow.detail.access_key_id, undefined);
  assert.equal(unknownRow.detail.attribution, undefined);
});

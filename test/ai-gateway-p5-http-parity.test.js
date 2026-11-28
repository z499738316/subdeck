import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startSyntheticInstance } from './helpers/p2cd-instance.js';

/*
 * P5 `/cc` HTTP 契约与基线 parity：39f523c worktree vs 当前工作树。
 * 两侧启动隔离实例，共用 127.0.0.1 回环 stub 上游（精确 origin 放行、
 * 其余网络请求由 fetch 桩 fail-closed）。只比较状态/头/体与上游收到的
 * 请求；不比较端口、request-id、动态生成的 id 与时间戳。
 */

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASE = '39f523c';
const worktree = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-p5-http-wt-'));
const suffix = crypto.randomBytes(3).toString('hex');
const TOKEN = 'p5-http-test-gateway-token';
const UPSTREAM_KEY = 'p5-http-test-upstream-key';
const SECRET_MARK = 'p5-should-not-leak';
const slugs = {
  anth: `p5http-a-${suffix}`,
  openai: `p5http-o-${suffix}`,
  responses: `p5http-r-${suffix}`,
  disabled: `p5http-off-${suffix}`,
  err401: `p5http-e401-${suffix}`,
  err429: `p5http-e429-${suffix}`,
  err500: `p5http-e500-${suffix}`,
  err504: `p5http-e504-${suffix}`,
  err401nc: `p5http-e401nc-${suffix}`,
  err429nc: `p5http-e429nc-${suffix}`,
  err500nc: `p5http-e500nc-${suffix}`,
};
const HEADER_KEYS = [
  'content-type',
  'cache-control',
  'allow',
  'www-authenticate',
  'retry-after',
  'x-budget-reset-at',
  'access-control-allow-origin',
  'access-control-allow-methods',
  'access-control-allow-headers',
  'access-control-expose-headers',
  'access-control-max-age',
];

let stub = null;
let origin = '';
const hits = [];
let base = null;
let current = null;

function sendJson(res, status, value, headers = {}) {
  const text = JSON.stringify(value);
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

function sendSse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(chunks.join(''));
}

const ANTHROPIC_SSE = [
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_stub","type":"message","role":"assistant","model":"p5-mock","content":[],"stop_reason":null,"stop_sequence":null,"usage":{"input_tokens":5,"output_tokens":0}}}\n\n',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"pong"}}\n\n',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}\n\n',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":1}}\n\n',
  'event: message_stop\ndata: {"type":"message_stop"}\n\n',
];
const OPENAI_SSE = [
  'data: {"id":"chatcmpl-stub","object":"chat.completion.chunk","created":1,"model":"p5-mock","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n',
  'data: {"id":"chatcmpl-stub","object":"chat.completion.chunk","created":1,"model":"p5-mock","choices":[{"index":0,"delta":{"content":"pong"},"finish_reason":null}]}\n\n',
  'data: {"id":"chatcmpl-stub","object":"chat.completion.chunk","created":1,"model":"p5-mock","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n',
  'data: [DONE]\n\n',
];

function anthropicMessage() {
  return {
    id: 'msg_stub',
    type: 'message',
    role: 'assistant',
    model: 'p5-mock',
    content: [{ type: 'text', text: 'pong' }],
    stop_reason: 'end_turn',
    stop_sequence: null,
    usage: { input_tokens: 5, output_tokens: 1 },
  };
}

function openAiCompletion() {
  return {
    id: 'chatcmpl-stub',
    object: 'chat.completion',
    created: 1,
    model: 'p5-mock',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: 'pong' },
        logprobs: null,
        finish_reason: 'stop',
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 1, total_tokens: 6 },
  };
}

function handleStub(req, res, raw) {
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  let body;
  try {
    body = raw ? JSON.parse(raw) : null;
  } catch {
    body = raw;
  }
  const errorStatus = Number(pathname.match(/^\/err(\d{3})\//)?.[1] || 0);
  if (errorStatus) {
    const headers = errorStatus === 429 ? { 'retry-after': '7' } : {};
    sendJson(
      res,
      errorStatus,
      { error: { message: `${SECRET_MARK} ${UPSTREAM_KEY} at ${origin}` } },
      headers,
    );
    return;
  }
  if (pathname.endsWith('/v1/messages/count_tokens')) {
    sendJson(res, 200, { input_tokens: 231 });
    return;
  }
  if (pathname.endsWith('/v1/messages')) {
    if (body?.stream) sendSse(res, ANTHROPIC_SSE);
    else sendJson(res, 200, anthropicMessage());
    return;
  }
  if (pathname.endsWith('/v1/chat/completions')) {
    if (body?.stream) sendSse(res, OPENAI_SSE);
    else sendJson(res, 200, openAiCompletion());
    return;
  }
  if (pathname.endsWith('/v1/responses/compact')) {
    sendJson(res, 200, {
      id: 'resp_compact_stub',
      object: 'response.compaction',
      status: 'completed',
      model: 'p5-mock',
      output: [],
    });
    return;
  }
  if (pathname.endsWith('/v1/responses')) {
    sendJson(res, 200, {
      id: 'resp_stub',
      object: 'response',
      status: 'completed',
      model: 'p5-mock',
      output: [
        { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'pong' }] },
      ],
      usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
    });
    return;
  }
  sendJson(res, 404, { error: { message: 'stub not found' } });
}

async function startStub() {
  stub = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      hits.push({ method: req.method, path: req.url, headers: req.headers, body: raw });
      handleStub(req, res, raw);
    });
  });
  await new Promise((resolve, reject) => {
    stub.once('error', reject);
    stub.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${stub.address().port}`;
}

async function createResource(instance, key, protocol, extra = {}) {
  const response = await instance.request('/api/resources', {
    method: 'POST',
    body: {
      name: `P5 ${key}`,
      slug: `p5http-${key}-${suffix}`,
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol,
        baseUrl: origin,
        model: `p5-${key}`,
        auth: protocol === 'anthropic' ? 'x-api-key' : 'bearer',
        allowPrivate: true,
        apiKey: UPSTREAM_KEY,
        ...extra,
      },
    },
  });
  assert.equal(response.status, 201, `创建资源 ${key}: ${response.text}`);
  return response.body.resource;
}

async function createAggregate(instance, key, resource, extra = {}) {
  const response = await instance.request('/api/aggregates', {
    method: 'POST',
    body: {
      name: `P5 ${key}`,
      slug: slugs[key],
      kind: 'ai',
      enabled: true,
      accessToken: TOKEN,
      config: {
        modelIds: resource ? [resource.id] : [],
        strategy: 'first',
        failover: false,
        ...extra,
      },
    },
  });
  assert.equal(response.status, 201, `创建聚合 ${key}: ${response.text}`);
  return response.body.aggregate;
}

async function createErrorAggregate(instance, key, status) {
  const resource = await createResource(instance, key, 'anthropic', {
    baseUrl: `${origin}/err${status}`,
  });
  return createAggregate(instance, key, resource);
}

async function createNonChatErrorAggregate(instance, key, status) {
  const resource = await createResource(instance, key, 'openai', {
    baseUrl: `${origin}/err${status}`,
    modelType: 'embedding',
    endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
  });
  return createAggregate(instance, key, resource, { scene: 'embedding' });
}

async function seed(instance) {
  await instance.login();
  const anth = await createResource(instance, 'anth', 'anthropic');
  const openai = await createResource(instance, 'openai', 'openai');
  const responses = await createResource(instance, 'responses', 'openai', {
    endpoints: [
      { type: 'openai-response', path: '/v1/responses', method: 'POST' },
      { type: 'openai-response-compact', path: '/v1/responses/compact', method: 'POST' },
    ],
  });
  await createAggregate(instance, 'anth', anth);
  await createAggregate(instance, 'openai', openai);
  await createAggregate(instance, 'responses', responses);
  await instance.request('/api/aggregates', {
    method: 'POST',
    body: {
      name: 'P5 disabled',
      slug: slugs.disabled,
      kind: 'ai',
      enabled: false,
      accessToken: TOKEN,
      config: { modelIds: [], strategy: 'first', failover: false },
    },
  });
  for (const [key, status] of [
    ['err401', 401],
    ['err429', 429],
    ['err500', 500],
    ['err504', 504],
  ]) {
    await createErrorAggregate(instance, key, status);
  }
  await createNonChatErrorAggregate(instance, 'err401nc', 401);
  await createNonChatErrorAggregate(instance, 'err429nc', 429);
  await createNonChatErrorAggregate(instance, 'err500nc', 500);
}

function normalizeText(text) {
  return String(text)
    .replace(/(msg|toolu|chatcmpl|call)[_-][0-9a-f]{32}/g, '$1_[id]')
    .replace(/"created":\d+/g, '"created":0');
}

function pickHeaders(headers) {
  const out = {};
  for (const key of HEADER_KEYS) {
    if (headers[key] !== undefined) out[key] = headers[key];
  }
  return out;
}

function normalizeResult(result) {
  const text = normalizeText(result.text);
  let body;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: result.status, headers: pickHeaders(result.headers), body };
}

function normalizeHit(hit) {
  return {
    method: hit.method,
    path: hit.path,
    headers: {
      'content-type': hit.headers['content-type'],
      accept: hit.headers.accept,
      'anthropic-version': hit.headers['anthropic-version'],
      'anthropic-beta': hit.headers['anthropic-beta'],
      'x-api-key': hit.headers['x-api-key'],
      authorization: hit.headers.authorization,
    },
    body: normalizeText(hit.body),
  };
}

async function capture(instance, run) {
  hits.length = 0;
  const result = await run(instance);
  return { result: normalizeResult(result), seen: hits.splice(0).map(normalizeHit) };
}

/**
 * /info 在 2.6.0 有意改版（mode/targets 取代 strategy/failover，scene 仅默认筛选），
 * 与基线只比较不变契约：身份、启用状态、入口、鉴权与协议集合。
 */
function stableResponse(result) {
  const body = result.body;
  if (!body || typeof body !== 'object' || body.kind !== 'ai' || !body.auth) return result;
  return {
    ...result,
    body: {
      name: body.name,
      slug: body.slug,
      kind: body.kind,
      enabled: body.enabled,
      endpoints: body.endpoints,
      inbound_protocols: body.inbound_protocols,
      auth: body.auth,
    },
  };
}

async function compareRequest(label, request) {
  const left = await capture(base, request);
  const right = await capture(current, request);
  assert.deepEqual(stableResponse(right.result), stableResponse(left.result), `${label}（响应）`);
  assert.deepEqual(right.seen, left.seen, `${label}（上游请求）`);
  return right;
}

function options({ method = 'GET', token = TOKEN, headers = {}, body } = {}) {
  const finalHeaders = { ...headers };
  if (token) finalHeaders.authorization = `Bearer ${token}`;
  return { method, headers: finalHeaders, body, auth: false };
}

async function getInfo(instance, slug, extra = {}) {
  return instance.request(`/cc/${slug}`, options(extra));
}

function bearer(token) {
  return { authorization: `Bearer ${token}` };
}

function messageBody(model, stream = false) {
  return {
    model,
    max_tokens: 16,
    messages: [{ role: 'user', content: 'hi' }],
    ...(stream ? { stream: true } : {}),
  };
}

function chatBody(model, stream = false) {
  return {
    model,
    messages: [{ role: 'user', content: 'hi' }],
    ...(stream ? { stream: true } : {}),
  };
}

before(async () => {
  execFileSync('git', ['worktree', 'add', '--detach', worktree, BASE], { cwd: root });
  await startStub();
  const env = { SUBDECK_SYNTHETIC_ALLOW_ORIGIN: origin };
  base = await startSyntheticInstance({ cwd: worktree, env });
  current = await startSyntheticInstance({ cwd: root, env });
  await seed(base);
  await seed(current);
});

after(async () => {
  for (const instance of [base, current]) {
    try {
      await instance?.dispose();
    } catch {
      /* ignore */
    }
  }
  if (stub) await new Promise((resolve) => stub.close(resolve));
  try {
    execFileSync('git', ['worktree', 'remove', '--force', worktree], { cwd: root });
  } catch {
    fs.rmSync(worktree, { recursive: true, force: true });
  }
});

test('P5 HTTP 鉴权矩阵：四种密钥来源与 401 语义一致', async () => {
  const path = `/cc/${slugs.anth}`;
  await compareRequest('x-api-key', (instance) =>
    instance.request(path, options({ token: '', headers: { 'x-api-key': TOKEN } })),
  );
  await compareRequest('Authorization Bearer', (instance) =>
    instance.request(path, options({ headers: { authorization: `Bearer ${TOKEN}` }, token: '' })),
  );
  await compareRequest('x-access-token', (instance) =>
    instance.request(path, options({ token: '', headers: { 'x-access-token': TOKEN } })),
  );
  await compareRequest('query token', (instance) =>
    instance.request(`${path}?token=${TOKEN}`, options({ token: '' })),
  );
  await compareRequest('query 优先于错误头', (instance) =>
    instance.request(`${path}?token=${TOKEN}`, options({ token: '', headers: bearer('wrong') })),
  );
  const missing = (
    await compareRequest('缺失密钥', (instance) => instance.request(path, options({ token: '' })))
  ).result;
  assert.equal(missing.status, 401);
  assert.equal(missing.headers['www-authenticate'], 'Bearer');
  assert.equal(missing.headers['access-control-allow-origin'], '*');
  assert.equal(missing.body.error.type, 'authentication_error');
  const wrong = (
    await compareRequest('错误密钥', (instance) =>
      instance.request(path, options({ headers: bearer('wrong-token'), token: '' })),
    )
  ).result;
  assert.equal(wrong.status, 401);
});

test('P5 HTTP 信息/模型列表与非网关路径、方法约束一致', async () => {
  await compareRequest('info', (instance) => getInfo(instance, slugs.anth));
  await compareRequest('info HEAD', (instance) =>
    instance.request(`/cc/${slugs.anth}`, options({ method: 'HEAD' })),
  );
  await compareRequest('models', (instance) =>
    instance.request(`/cc/${slugs.anth}/v1/models`, options()),
  );
  await compareRequest('models HEAD', (instance) =>
    instance.request(`/cc/${slugs.anth}/v1/models`, options({ method: 'HEAD' })),
  );
  await compareRequest('model detail', (instance) =>
    instance.request(`/cc/${slugs.anth}/v1/models/p5-anth`, options()),
  );
  const unknownModel = (
    await compareRequest('unknown model', (instance) =>
      instance.request(`/cc/${slugs.anth}/v1/models/p5-nope`, options()),
    )
  ).result;
  assert.equal(unknownModel.status, 404);
  assert.equal(unknownModel.body.error.type, 'not_found_error');
  const unknownPath = (
    await compareRequest('unknown path', (instance) =>
      instance.request(`/cc/${slugs.anth}/v1/nope`, options()),
    )
  ).result;
  assert.equal(unknownPath.status, 404);
  const unknownSlug = (
    await compareRequest('unknown slug', (instance) => getInfo(instance, `p5-missing-${suffix}`))
  ).result;
  assert.equal(unknownSlug.status, 404);
  const disabled = (
    await compareRequest('disabled aggregate', (instance) => getInfo(instance, slugs.disabled))
  ).result;
  assert.equal(disabled.status, 404);
});

test('P5 HTTP 方法约束 405 与 Allow 基线一致', async () => {
  const postInfo = (
    await compareRequest('POST info 405', (instance) =>
      instance.request(`/cc/${slugs.anth}`, options({ method: 'POST', body: {} })),
    )
  ).result;
  assert.equal(postInfo.status, 405);
  assert.equal(postInfo.headers.allow, 'GET, HEAD');
  const postModels = (
    await compareRequest('POST models 405', (instance) =>
      instance.request(`/cc/${slugs.anth}/v1/models`, options({ method: 'POST', body: {} })),
    )
  ).result;
  assert.equal(postModels.status, 405);
  const getMessages = (
    await compareRequest('GET messages 405', (instance) =>
      instance.request(`/cc/${slugs.anth}/v1/messages`, options()),
    )
  ).result;
  assert.equal(getMessages.status, 405);
  assert.equal(getMessages.headers.allow, 'POST, OPTIONS');
  const getChat = (
    await compareRequest('GET chat 405', (instance) =>
      instance.request(`/cc/${slugs.openai}/v1/chat/completions`, options()),
    )
  ).result;
  assert.equal(getChat.status, 405);
  assert.equal(getChat.headers.allow, 'POST, OPTIONS');
});

test('P5 HTTP CORS/OPTIONS/415 与基线一致', async () => {
  const known = (
    await compareRequest('OPTIONS known', (instance) =>
      instance.request(`/cc/${slugs.anth}/v1/messages`, { method: 'OPTIONS', auth: false }),
    )
  ).result;
  assert.equal(known.status, 204);
  assert.equal(known.headers['access-control-allow-origin'], '*');
  assert.equal(known.headers['access-control-allow-methods'], 'GET, POST, OPTIONS');
  assert.equal(known.headers['access-control-max-age'], '86400');
  const unknown = (
    await compareRequest('OPTIONS unknown', (instance) =>
      instance.request(`/cc/p5-missing-${suffix}/deep/path`, { method: 'OPTIONS', auth: false }),
    )
  ).result;
  assert.equal(unknown.status, 204);
  assert.equal(unknown.headers['access-control-allow-origin'], '*');
  const notMultipart = (
    await compareRequest('ASR 非 multipart 415', (instance) =>
      instance.request(
        `/cc/${slugs.anth}/v1/audio/transcriptions`,
        options({ method: 'POST', body: {}, headers: { 'x-api-key': TOKEN } }),
      ),
    )
  ).result;
  assert.equal(notMultipart.status, 415);
  assert.equal(notMultipart.body.error.type, 'invalid_request_error');
  assert.equal(notMultipart.headers['access-control-allow-origin'], '*');
});

test('P5 HTTP 协议转换：Anthropic 入站 ↔ OpenAI 上游与直通', async () => {
  const converted = (
    await compareRequest('Anthropic 入站转 OpenAI 上游（非流式）', (instance) =>
      instance.request(
        `/cc/${slugs.openai}/v1/messages`,
        options({
          method: 'POST',
          headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
          body: messageBody('p5-openai'),
        }),
      ),
    )
  ).result;
  assert.equal(converted.body.type, 'message');
  assert.equal(converted.body.content[0].text, 'pong');
  const streamed = (
    await compareRequest('Anthropic 入站转 OpenAI 上游（流式）', (instance) =>
      instance.request(
        `/cc/${slugs.openai}/v1/messages`,
        options({
          method: 'POST',
          headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
          body: messageBody('p5-openai', true),
        }),
      ),
    )
  ).result;
  assert.match(streamed.body, /event: message_start/);
  assert.match(streamed.body, /event: message_stop/);
  const passthrough = await compareRequest('Anthropic 直通', (instance) =>
    instance.request(
      `/cc/${slugs.anth}/v1/messages`,
      options({
        method: 'POST',
        headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
        body: messageBody('p5-anth'),
      }),
    ),
  );
  assert.equal(passthrough.result.body.type, 'message');
  assert.match(passthrough.seen[0].path, /\/v1\/messages$/);
  assert.match(passthrough.seen[0].body, /"messages"/);
});

test('P5 HTTP 协议转换：OpenAI 入站 ↔ Anthropic 上游与直通', async () => {
  const converted = (
    await compareRequest('OpenAI 入站转 Anthropic 上游（非流式）', (instance) =>
      instance.request(
        `/cc/${slugs.anth}/v1/chat/completions`,
        options({ method: 'POST', body: chatBody('p5-anth') }),
      ),
    )
  ).result;
  assert.equal(converted.body.object, 'chat.completion');
  assert.equal(converted.body.choices[0].message.content, 'pong');
  const streamed = (
    await compareRequest('OpenAI 入站转 Anthropic 上游（流式）', (instance) =>
      instance.request(
        `/cc/${slugs.anth}/v1/chat/completions`,
        options({ method: 'POST', body: chatBody('p5-anth', true) }),
      ),
    )
  ).result;
  assert.match(streamed.body, /"object":"chat\.completion\.chunk"/);
  assert.match(streamed.body, /data: \[DONE\]/);
  const passthrough = await compareRequest('OpenAI 直通', (instance) =>
    instance.request(
      `/cc/${slugs.openai}/v1/chat/completions`,
      options({ method: 'POST', body: chatBody('p5-openai') }),
    ),
  );
  assert.equal(passthrough.result.body.object, 'chat.completion');
  assert.match(passthrough.seen[0].path, /\/v1\/chat\/completions$/);
  const count = await compareRequest('count_tokens', (instance) =>
    instance.request(
      `/cc/${slugs.anth}/v1/messages/count_tokens`,
      options({
        method: 'POST',
        headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
        body: messageBody('p5-anth'),
      }),
    ),
  );
  assert.equal(count.result.body.input_tokens, 231);
  assert.match(count.seen[0].path, /\/v1\/messages\/count_tokens$/);
});

test('P5 HTTP Responses/Compact 直通与基线一致', async () => {
  const response = (
    await compareRequest('Responses', (instance) =>
      instance.request(
        `/cc/${slugs.responses}/v1/responses`,
        options({ method: 'POST', body: { model: 'p5-responses', input: 'hi' } }),
      ),
    )
  ).result;
  assert.equal(response.body.object, 'response');
  const compact = (
    await compareRequest('Responses Compact', (instance) =>
      instance.request(
        `/cc/${slugs.responses}/v1/responses/compact`,
        options({ method: 'POST', body: { model: 'p5-responses', input: 'hi' } }),
      ),
    )
  ).result;
  assert.equal(compact.body.object, 'response.compaction');
});

test('P5 HTTP 上游错误映射与脱敏一致', async () => {
  const cases = [
    ['err401', 502],
    ['err429', 429],
    ['err500', 502],
    ['err504', 504],
  ];
  for (const [key, status] of cases) {
    const result = (
      await compareRequest(`上游 ${key}`, (instance) =>
        instance.request(
          `/cc/${slugs[key]}/v1/messages`,
          options({
            method: 'POST',
            headers: { 'x-api-key': TOKEN, 'anthropic-version': '2023-06-01' },
            body: messageBody(`p5-${key}`),
          }),
        ),
      )
    ).result;
    assert.equal(result.status, status, key);
    const text = JSON.stringify(result.body);
    assert.equal(text.includes(SECRET_MARK), false, `${key} 泄漏上游标记`);
    assert.equal(text.includes(UPSTREAM_KEY), false, `${key} 泄漏上游密钥`);
    assert.equal(text.includes(origin), false, `${key} 泄漏上游地址`);
  }
});

test('P5 HTTP 非对话入口 429 透传 Retry-After、4xx 保留、5xx 转 502 且脱敏一致', async () => {
  const limited = (
    await compareRequest('非对话上游 429', (instance) =>
      instance.request(
        `/cc/${slugs.err429nc}/v1/embeddings`,
        options({ method: 'POST', body: { model: 'p5-err429nc', input: 'hi' } }),
      ),
    )
  ).result;
  assert.equal(limited.status, 429);
  assert.equal(limited.headers['retry-after'], '7');
  const preserved = (
    await compareRequest('非对话上游 401', (instance) =>
      instance.request(
        `/cc/${slugs.err401nc}/v1/embeddings`,
        options({ method: 'POST', body: { model: 'p5-err401nc', input: 'hi' } }),
      ),
    )
  ).result;
  assert.equal(preserved.status, 401);
  // 非对话入口按基线保留脱敏后的上游详情，但不得出现密钥或上游地址。
  const preservedText = JSON.stringify(preserved.body);
  assert.equal(preservedText.includes(SECRET_MARK), true);
  assert.equal(preservedText.includes(UPSTREAM_KEY), false);
  assert.equal(preservedText.includes(origin), false);
  const mapped = (
    await compareRequest('非对话上游 500', (instance) =>
      instance.request(
        `/cc/${slugs.err500nc}/v1/embeddings`,
        options({ method: 'POST', body: { model: 'p5-err500nc', input: 'hi' } }),
      ),
    )
  ).result;
  assert.equal(mapped.status, 502);
  assert.equal(JSON.stringify(mapped.body).includes(UPSTREAM_KEY), false);
});

test('P5 HTTP 用量计数与访问日志与基线一致', () => {
  const counterSql = `SELECT scope_type, scope_id, period_type, period_key, tokens_in, tokens_out,
      requests, billable_requests, cost, cost_unknown, characters, audio_seconds, images,
      video_seconds, estimated_requests
    FROM ai_usage_counters ORDER BY scope_type, scope_id, period_type, period_key`;
  assert.deepEqual(current.query.all(counterSql), base.query.all(counterSql));
});

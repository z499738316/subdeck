/*
 * AI 聚合两种模式的候选语义（2026-11-29 用户冻结，01 §4 / AC-01～AC-11、18、19）：
 * - primary_backup：忽略客户端 model，纯 targets[] 顺序，priority/weight 不参与；
 * - regular：model 精确匹配 mappings，priority 分层 + 同层 weight 不放回抽样；
 * - chat / count_tokens / 七个非对话入口 / TTS 前置检查共用同一模式分支；
 * - 主备 404/503/400 使用池级文案，不再出现名称未命中的 model_not_found。
 * 全部上游用 stubFetch 模拟；DATA_DIR 为临时目录，不触达真实网络。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-mode-routing-'));
process.env.DATA_DIR = dataDir;

const {
  AiUpstreamError,
  buildChatCandidates,
  buildNonChatCandidates,
  handleAudioSpeechRequest,
  handleCountTokensRequest,
  handleEmbeddingsRequest,
  normalCandidates,
  resetAiGatewayState,
  resetUpstreamKeyState,
  requestWithFailover,
  setAiGatewayRandomSource,
  setCooldownUntil,
} = await import('../src/modules/ai-gateway/service.js');
const { createUpstreamKey, markUpstreamKeyFailure, selectUpstreamKeys } =
  await import('../src/modules/ai-gateway/upstream-keys.js');
const { normalizeAggregateInput } = await import('../src/aggregates.js');
const { resolveAggregateTargets } = await import('../src/shared/ai/aggregate-targets.js');
const { db, findResourceById, insertResource } = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');
const { HttpError } = await import('../src/errors.js');

const originalFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});
test.beforeEach(() => {
  resetAiGatewayState();
  resetUpstreamKeyState();
  globalThis.fetch = originalFetch;
});

let seq = 0;
function row(model, mappings, type = 'chat') {
  return { model, mappings: mappings || [model], type, enabled: true };
}

function addAi({
  models,
  type = 'chat',
  protocol = 'anthropic',
  key = 'mode-upstream-key',
  enabled = true,
  baseUrl,
  aiExtra = {},
} = {}) {
  seq += 1;
  const rows = models || [row(`up-${seq}`, [`${type}-pub-${seq}`], type)];
  return insertResource({
    slug: `mode-${seq}`,
    name: `模式 ${seq}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled,
    aiKeyCipher: key ? encryptSecret(key) : '',
    ai: {
      protocol,
      baseUrl: baseUrl || `https://m${seq}.example.test`,
      model: rows[0].model,
      models: rows,
      auth: 'x-api-key',
      allowPrivate: false,
      modelType: type,
      ...aiExtra,
    },
  });
}

let aggSeq = 0;
function agg(targets, mode = 'primary_backup') {
  aggSeq += 1;
  return {
    id: 960000 + aggSeq,
    name: `模式聚合 ${aggSeq}`,
    slug: `mode-agg-${aggSeq}`,
    kind: 'ai',
    enabled: true,
    config: { mode, targets },
  };
}

function targetOf(resource, hitRow, priority = 10, weight = 10) {
  return {
    resourceId: resource.id,
    model: hitRow.model,
    type: hitRow.type || resource.ai.modelType,
    priority,
    weight,
  };
}

function candidateIds(candidates) {
  return candidates.map((candidate) => candidate.resource.id);
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const parsed = init.body ? JSON.parse(init.body) : null;
    const call = { url: String(url), init, headers: init.headers || {}, model: parsed?.model };
    calls.push(call);
    return handler(call);
  };
  return calls;
}

function fakeRes() {
  return {
    statusCode: 0,
    headers: null,
    body: '',
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(chunk = '') {
      this.body += chunk;
    },
  };
}

const CHAT_BODY = { max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] };
const OK_MESSAGE = { type: 'message', content: [] };

test('主备：未命中名称与第二目标名都命中第一目标（AC-01/02）', async () => {
  const a = addAi({ models: [row('up-a', ['a-name'])] });
  const b = addAi({ models: [row('up-b', ['b-name'])] });
  const aggregate = agg([targetOf(a, a.ai.models[0], 10), targetOf(b, b.ai.models[0], 100)]);
  const calls = stubFetch(() => jsonResponse(OK_MESSAGE));
  for (const model of ['not-in-any-mapping', 'b-name']) {
    calls.length = 0;
    const seen = [];
    const result = await requestWithFailover(aggregate, {
      body: { model, ...CHAT_BODY },
      stream: false,
      onUpstream: (info) => seen.push(info),
    });
    assert.equal(result.resource.id, a.id, `名称「${model}」仍命中第一目标`);
    assert.deepEqual(
      calls.map((call) => call.model),
      ['up-a'],
      '上游只调用第一目标',
    );
    assert.equal(seen.length, 1);
    assert.equal(seen[0].model, 'a-name', '日志 model 取命中目标对外名');
    assert.equal(seen[0].upstreamModel, 'up-a');
    assert.equal(seen[0].mode, 'primary_backup');
    assert.equal(seen[0].targetType, 'chat');
    assert.equal(seen[0].priority, 10);
    assert.equal(seen[0].weight, 10);
  }
});

test('主备：尝试顺序严格等于 targets[]，与 priority 无关（AC-03）', async () => {
  const a = addAi({ models: [row('up-a', ['a-name'])] });
  const b = addAi({ models: [row('up-b', ['b-name'])] });
  const c = addAi({ models: [row('up-c', ['c-name'])] });
  const aggregate = agg([
    targetOf(a, a.ai.models[0], 10),
    targetOf(b, b.ai.models[0], 5),
    targetOf(c, c.ai.models[0], 100),
  ]);
  const calls = stubFetch(({ model }) =>
    model === 'up-c' ? jsonResponse(OK_MESSAGE) : jsonResponse({ error: {} }, 500),
  );
  const result = await requestWithFailover(aggregate, {
    body: { model: 'any-name', ...CHAT_BODY },
    stream: false,
  });
  assert.equal(result.resource.id, c.id);
  assert.deepEqual(
    calls.map((call) => call.model),
    ['up-a', 'up-b', 'up-c'],
    'priority 最高的 C 最后尝试；成功后不再请求',
  );
});

test('主备：无该类型目标 404，端点全不兼容 400 池级（AC-04）', () => {
  const embedding = addAi({
    type: 'embedding',
    models: [row('up-emb', ['emb-name'], 'embedding')],
  });
  const embOnly = agg([targetOf(embedding, embedding.ai.models[0])]);
  assert.throws(
    () => buildChatCandidates(embOnly, { clientModel: 'unknown-name' }),
    (err) =>
      err instanceof HttpError &&
      err.status === 404 &&
      /该聚合未配置对话模型/.test(err.message) &&
      !Object.hasOwn(err.extra || {}, 'error'),
    '无 chat 目标：404 且不带 model_not_found',
  );
  assert.throws(
    () =>
      buildNonChatCandidates(embOnly, {
        model: 'unknown-name',
        types: ['embedding'],
        endpointTypes: ['moderation'],
        entryLabel: '向量',
      }),
    (err) =>
      err instanceof HttpError &&
      err.status === 400 &&
      /该聚合的向量模型均未配置可用端点/.test(err.message) &&
      !err.message.includes('unknown-name'),
    '主备端点全不兼容：400 池级文案不点名客户端模型',
  );

  const anthropicChat = addAi({ models: [row('up-a', ['a-name'])] });
  const chatAgg = agg([targetOf(anthropicChat, anthropicChat.ai.models[0])]);
  assert.throws(
    () => buildChatCandidates(chatAgg, { clientModel: 'client-model', inbound: 'responses' }),
    (err) => err instanceof HttpError && err.status === 400 && /Responses 端点/.test(err.message),
    '端点与入站协议不兼容沿用 400',
  );
});

test('主备：全部不可用/冷却 503 用池级文案（AC-04）', async () => {
  const disabled = addAi({ enabled: false, models: [row('up-d', ['d-name'])] });
  const noKey = addAi({ key: '', models: [row('up-n', ['n-name'])] });
  const cooling = addAi({ models: [row('up-c', ['c-name'])] });
  const aggregate = agg([
    targetOf(disabled, disabled.ai.models[0]),
    targetOf(noKey, noKey.ai.models[0]),
    targetOf(cooling, cooling.ai.models[0]),
  ]);
  setCooldownUntil(cooling.id, Date.now() + 60_000);
  let calls = 0;
  stubFetch(() => {
    calls += 1;
    return jsonResponse(OK_MESSAGE);
  });
  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: { model: 'client-name', ...CHAT_BODY },
        stream: false,
      }),
    (err) =>
      err instanceof HttpError &&
      err.status === 503 &&
      err.message === '该聚合的对话模型当前均不可用',
    '503 使用池级文案，不写客户端模型名',
  );
  assert.equal(calls, 0);
});

test('主备：Key 全部冷却触发 503 时仍为池级文案（AC-04/05）', async () => {
  const a = addAi({ key: '', models: [row('up-a', ['a-name'])] });
  createUpstreamKey(a.id, { name: 'k1', key: 'sk-mode-k1-0001' });
  const keys = selectUpstreamKeys(findResourceById(a.id));
  markUpstreamKeyFailure(a.id, keys[0], 500);
  const aggregate = agg([targetOf(a, a.ai.models[0])]);
  let calls = 0;
  stubFetch(() => {
    calls += 1;
    return jsonResponse(OK_MESSAGE);
  });
  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: { model: 'unknown-name', ...CHAT_BODY },
        stream: false,
      }),
    (err) =>
      err instanceof AiUpstreamError &&
      err.status === 503 &&
      err.message === '该聚合的对话模型当前均不可用',
  );
  assert.equal(calls, 0, 'Key 全部冷却时不请求上游');
});

test('非对话主备：启用 Key 全部冷却 503 用池级文案（AC-04/T-08）', async () => {
  const resource = addAi({
    type: 'embedding',
    key: '',
    models: [row('emb-up', ['emb-name'], 'embedding')],
  });
  createUpstreamKey(resource.id, { name: 'k1', key: 'sk-mode-emb-0001' });
  markUpstreamKeyFailure(resource.id, selectUpstreamKeys(findResourceById(resource.id))[0], 500);
  // 模拟重启后：内存资源冷却清空，DB 中的 Key 冷却保留，候选仍会进入 attempt。
  resetAiGatewayState();
  assert.deepEqual(selectUpstreamKeys(findResourceById(resource.id)), [], 'Key 冷却仍在');
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({});
  };

  const primary = agg([targetOf(resource, resource.ai.models[0])]);
  await assert.rejects(
    () =>
      handleEmbeddingsRequest({
        res: fakeRes(),
        aggregate: primary,
        body: { model: 'arbitrary-name', input: 'hi' },
        clientHeaders: {},
      }),
    (err) => {
      assert.ok(err instanceof AiUpstreamError);
      assert.equal(err.status, 503);
      assert.equal(err.retryable, true);
      assert.equal(err.message, '该聚合的向量模型当前均不可用');
      assert.ok(!err.message.includes(resource.name), '池级文案不点名资源展示名');
      return true;
    },
  );
  assert.equal(calls, 0, 'Key 全部冷却时不请求上游');

  const regular = agg([targetOf(resource, resource.ai.models[0])], 'regular');
  await assert.rejects(
    () =>
      handleEmbeddingsRequest({
        res: fakeRes(),
        aggregate: regular,
        body: { model: 'emb-name', input: 'hi' },
        clientHeaders: {},
      }),
    (err) =>
      err instanceof AiUpstreamError &&
      err.status === 503 &&
      err.message.includes(`「${resource.name}」`),
    '常规模式保留资源级文案，未被 T-08 修复改写',
  );
  assert.equal(calls, 0);
});

test('主备：上游 400 停止切换，401 继续下一个目标（AC-04）', async () => {
  const a = addAi({ models: [row('up-a', ['a-name'])] });
  const b = addAi({ models: [row('up-b', ['b-name'])] });
  const aggregate = agg([targetOf(a, a.ai.models[0]), targetOf(b, b.ai.models[0])]);
  let calls = stubFetch(() => jsonResponse({ error: { message: 'bad params' } }, 400));
  await assert.rejects(
    () => requestWithFailover(aggregate, { body: { model: 'any', ...CHAT_BODY }, stream: false }),
    (err) => err instanceof AiUpstreamError && err.status === 400 && err.retryable === false,
  );
  assert.equal(calls.length, 1, '上游 400 立即返回，不切下一个目标');

  resetAiGatewayState();
  resetUpstreamKeyState();
  calls = stubFetch(({ model }) =>
    model === 'up-a' ? jsonResponse({ error: { message: 'auth' } }, 401) : jsonResponse(OK_MESSAGE),
  );
  const result = await requestWithFailover(aggregate, {
    body: { model: 'any', ...CHAT_BODY },
    stream: false,
  });
  assert.equal(result.resource.id, b.id, '401 继续切到下一个目标');
  assert.equal(calls.length, 2);
});

test('主备：目标内 Key 轮换成功则不切目标（AC-05）', async () => {
  const a = addAi({ key: '', models: [row('up-a', ['a-name'])] });
  createUpstreamKey(a.id, { name: 'k1', key: 'sk-mode-a1-0001' });
  createUpstreamKey(a.id, { name: 'k2', key: 'sk-mode-a2-0002' });
  const b = addAi({ models: [row('up-b', ['b-name'])] });
  const aggregate = agg([targetOf(a, a.ai.models[0]), targetOf(b, b.ai.models[0])]);
  const calls = stubFetch(({ headers }) =>
    headers['x-api-key'] === 'sk-mode-a1-0001'
      ? jsonResponse({ error: { message: 'auth' } }, 401)
      : jsonResponse(OK_MESSAGE),
  );
  const result = await requestWithFailover(aggregate, {
    body: { model: 'any-name', ...CHAT_BODY },
    stream: false,
  });
  assert.equal(result.resource.id, a.id, '第二把 Key 成功，不切到 B');
  assert.deepEqual(
    calls.map((call) => call.headers['x-api-key']),
    ['sk-mode-a1-0001', 'sk-mode-a2-0002'],
  );
});

test('主备：目标全部 Key 失败后才切下一目标（AC-05）', async () => {
  const a = addAi({ key: '', models: [row('up-a', ['a-name'])] });
  createUpstreamKey(a.id, { name: 'k1', key: 'sk-mode-b1-0001' });
  createUpstreamKey(a.id, { name: 'k2', key: 'sk-mode-b2-0002' });
  const b = addAi({ models: [row('up-b', ['b-name'])] });
  const aggregate = agg([targetOf(a, a.ai.models[0]), targetOf(b, b.ai.models[0])]);
  const calls = stubFetch(({ headers }) =>
    headers['x-api-key']?.startsWith('sk-mode-b')
      ? jsonResponse({ error: {} }, 401)
      : jsonResponse(OK_MESSAGE),
  );
  const result = await requestWithFailover(aggregate, {
    body: { model: 'any-name', ...CHAT_BODY },
    stream: false,
  });
  assert.equal(result.resource.id, b.id);
  assert.equal(calls.length, 3, 'A 两把 Key 各 1 次，再切到 B');
});

test('常规：名称 trim + 区分大小写精确匹配，未命中 404（AC-06）', () => {
  const a = addAi({ models: [row('up-a', ['a1', 'a2'])] });
  const b = addAi({ models: [row('up-b', ['b1'])] });
  const aggregate = agg([targetOf(a, a.ai.models[0]), targetOf(b, b.ai.models[0])], 'regular');
  assert.deepEqual(candidateIds(buildChatCandidates(aggregate, { clientModel: 'a2' })), [a.id]);
  assert.deepEqual(candidateIds(buildChatCandidates(aggregate, { clientModel: '  a1  ' })), [a.id]);
  assert.throws(
    () => buildChatCandidates(aggregate, { clientModel: 'A2', inbound: 'openai' }),
    (err) => err.status === 404 && err.extra?.error?.code === 'model_not_found',
    '大小写不同按未命中 404（OpenAI 风格带 code）',
  );
  assert.throws(
    () => buildChatCandidates(aggregate, { clientModel: 'unknown', inbound: 'anthropic' }),
    (err) => err.status === 404 && !Object.hasOwn(err.extra || {}, 'error'),
    'Anthropic 未命中不带 error.code',
  );
});

test('常规：priority 分层 + 同层 weight 不放回抽样（AC-07）', async () => {
  const a = addAi({ models: [row('up-a', ['shared'])] });
  const b = addAi({ models: [row('up-b', ['shared'])] });
  const c = addAi({ models: [row('up-c', ['shared'])] });
  const aggregate = agg(
    [
      targetOf(a, a.ai.models[0], 10, 1),
      targetOf(b, b.ai.models[0], 10, 99),
      targetOf(c, c.ai.models[0], 20, 10),
    ],
    'regular',
  );
  try {
    setAiGatewayRandomSource(() => 0);
    assert.deepEqual(candidateIds(buildChatCandidates(aggregate, { clientModel: 'shared' })), [
      c.id,
      a.id,
      b.id,
    ]);
    setAiGatewayRandomSource(() => 0.99);
    assert.deepEqual(candidateIds(buildChatCandidates(aggregate, { clientModel: 'shared' })), [
      c.id,
      b.id,
      a.id,
    ]);
    // 失败会写入目标冷却，放到候选顺序断言之后验证一次请求内的尝试顺序。
    setAiGatewayRandomSource(() => 0);
    const calls = stubFetch(({ model }) =>
      model === 'up-b' ? jsonResponse(OK_MESSAGE) : jsonResponse({ error: {} }, 500),
    );
    const result = await requestWithFailover(aggregate, {
      body: { model: 'shared', ...CHAT_BODY },
      stream: false,
    });
    assert.equal(result.resource.id, b.id);
    assert.deepEqual(
      calls.map((call) => call.model),
      ['up-c', 'up-a', 'up-b'],
      '高层先试；同层抽样顺序不重复，失败继续',
    );
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('空 model：chat 仍 400，非对话使用全部兼容目标（AC-08）', () => {
  const chat = addAi({ models: [row('up-chat', ['chat-name'])] });
  const embedding = addAi({
    type: 'embedding',
    models: [row('up-emb', ['emb-name'], 'embedding')],
  });
  const regular = agg(
    [targetOf(chat, chat.ai.models[0]), targetOf(embedding, embedding.ai.models[0])],
    'regular',
  );
  assert.throws(
    () => normalCandidates(regular, [chat, embedding], ''),
    (err) =>
      err instanceof HttpError && err.status === 400 && /model 必须是非空字符串/.test(err.message),
  );
  assert.deepEqual(
    candidateIds(
      buildNonChatCandidates(regular, {
        model: '',
        types: ['embedding'],
        endpointTypes: ['embeddings'],
        entryLabel: '向量',
      }),
    ),
    [embedding.id],
    '非对话缺 model 使用该类型全部兼容目标',
  );
});

const NONCHAT_MATRIX = [
  { type: 'embedding', endpointType: 'embeddings', label: '向量' },
  { type: 'rerank', endpointType: 'jina-rerank', label: '重排' },
  { type: 'tts', endpointType: 'audio-speech', label: 'TTS' },
  { type: 'asr', endpointType: 'audio-transcription', label: 'ASR' },
  { type: 'image', endpointType: 'image-generation', label: '图像' },
  { type: 'video', endpointType: 'openai-video', label: '视频' },
  { type: 'moderation', endpointType: 'moderation', label: '审核' },
];

function nonChatFixtures() {
  return NONCHAT_MATRIX.map((entry) => {
    const first = addAi({
      type: entry.type,
      models: [row(`${entry.type}-up-1`, [`${entry.type}-name-1`], entry.type)],
    });
    const second = addAi({
      type: entry.type,
      models: [row(`${entry.type}-up-2`, [`${entry.type}-name-2`], entry.type)],
    });
    return { ...entry, first, second };
  });
}

test('非对话七入口：主备忽略名称、常规精确匹配（AC-09）', () => {
  const fixtures = nonChatFixtures();
  const targets = fixtures.flatMap((fixture) => [
    targetOf(fixture.first, fixture.first.ai.models[0], 10),
    targetOf(fixture.second, fixture.second.ai.models[0], 90),
  ]);
  const primary = agg(targets);
  const regular = agg(targets, 'regular');
  for (const fixture of fixtures) {
    const args = {
      types: [fixture.type],
      endpointTypes: [fixture.endpointType],
      entryLabel: fixture.label,
    };
    assert.deepEqual(
      candidateIds(buildNonChatCandidates(primary, { ...args, model: 'not-in-any-mapping' })),
      [fixture.first.id, fixture.second.id],
      `${fixture.type} 主备按 targets 顺序，与 priority 无关`,
    );
    assert.throws(
      () => buildNonChatCandidates(regular, { ...args, model: 'not-in-any-mapping' }),
      (err) =>
        err instanceof HttpError &&
        err.status === 404 &&
        err.extra?.error?.code === 'model_not_found',
      `${fixture.type} 常规未命中 404（OpenAI 风格）`,
    );
    assert.deepEqual(
      candidateIds(buildNonChatCandidates(regular, { ...args, model: `${fixture.type}-name-2` })),
      [fixture.second.id],
      `${fixture.type} 常规精确匹配第二目标对外名`,
    );
  }
});

test('count_tokens 主备：未知名称仍尝试首个 Anthropic 端点目标（AC-10）', async () => {
  const first = addAi({ models: [row('ct-up-1', ['ct-name-1'])] });
  const second = addAi({ models: [row('ct-up-2', ['ct-name-2'])] });
  const aggregate = agg([
    targetOf(first, first.ai.models[0]),
    targetOf(second, second.ai.models[0]),
  ]);
  const calls = stubFetch(() => jsonResponse({ input_tokens: 42 }));
  const res = fakeRes();
  await handleCountTokensRequest({
    res,
    aggregate,
    body: { model: 'not-in-any-mapping', messages: [{ role: 'user', content: 'hi' }] },
    clientHeaders: {},
  });
  assert.equal(res.statusCode, 200);
  assert.deepEqual(JSON.parse(res.body), { input_tokens: 42 });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /\/v1\/messages\/count_tokens$/);
  assert.equal(calls[0].model, 'ct-up-1', '命中 targets[] 第一目标的上游模型');
});

test('count_tokens 主备：跳过无 Anthropic 端点首目标，失败回退估算（AC-10）', async () => {
  const openaiChat = addAi({
    protocol: 'openai',
    models: [row('ct-openai', ['ct-openai-name'])],
  });
  const anthropicChat = addAi({ models: [row('ct-anthropic', ['ct-anthropic-name'])] });
  const aggregate = agg([
    targetOf(openaiChat, openaiChat.ai.models[0]),
    targetOf(anthropicChat, anthropicChat.ai.models[0]),
  ]);
  const calls = stubFetch(() => jsonResponse({ input_tokens: 7 }));
  const res = fakeRes();
  await handleCountTokensRequest({
    res,
    aggregate,
    body: { model: 'unknown-name', messages: [{ role: 'user', content: 'hi' }] },
    clientHeaders: {},
  });
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).input_tokens, 7);
  assert.deepEqual(
    calls.map((call) => call.model),
    ['ct-anthropic'],
  );

  calls.length = 0;
  globalThis.fetch = async () => {
    throw new Error('upstream down');
  };
  const fallback = fakeRes();
  await handleCountTokensRequest({
    res: fallback,
    aggregate,
    body: { model: 'unknown-name', messages: [{ role: 'user', content: 'hi' }] },
    clientHeaders: {},
  });
  assert.equal(fallback.statusCode, 200);
  assert.equal(fallback.headers['x-subdeck-token-estimate'], '1');
  assert.equal(typeof JSON.parse(fallback.body).input_tokens, 'number');
});

test('count_tokens 常规：未命中名称回退估算且不请求上游（AC-10）', async () => {
  const chat = addAi({ models: [row('ct-regular', ['ct-regular-name'])] });
  const aggregate = agg([targetOf(chat, chat.ai.models[0])], 'regular');
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({ input_tokens: 1 });
  };
  const res = fakeRes();
  await handleCountTokensRequest({
    res,
    aggregate,
    body: { model: 'ghost-name', messages: [{ role: 'user', content: 'hi' }] },
    clientHeaders: {},
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['x-subdeck-token-estimate'], '1');
  assert.equal(calls, 0, '常规未命中按现状回退本地估算');
});

function ttsResource({ provider, baseUrl }) {
  const typeConfig = provider ? { provider } : { defaultVoice: 'alloy' };
  return addAi({
    type: 'tts',
    protocol: 'openai',
    baseUrl,
    models: [
      row(
        `tts-${baseUrl.includes('a.example') ? 'a' : 'b'}`,
        [`tts-name-${baseUrl.includes('a.example') ? 'a' : 'b'}`],
        'tts',
      ),
    ],
    aiExtra: { typeConfig },
  });
}

function speechBody(model) {
  return { model, input: 'hi', voice: 'alloy' };
}

test('TTS 主备：作用域覆盖全部 tts 目标，跳过不健康目标（AC-11）', async () => {
  const broken = ttsResource({ provider: '', baseUrl: 'https://tts-a.example.test' });
  const healthy = ttsResource({ provider: 'openai', baseUrl: 'https://tts-b.example.test' });
  const aggregate = agg([
    targetOf(broken, broken.ai.models[0]),
    targetOf(healthy, healthy.ai.models[0]),
  ]);
  const audio = Buffer.from([1, 2, 3]);
  const calls = stubFetch(
    () =>
      new Response(audio, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg', 'content-length': String(audio.length) },
      }),
  );
  const res = fakeRes();
  await handleAudioSpeechRequest({
    res,
    aggregate,
    body: speechBody('any-client-name'),
    clientHeaders: {},
  });
  assert.equal(res.statusCode, 200);
  assert.equal(calls.length, 1, '迁移未完成的 T1 被跳过，只调用健康目标');
  assert.match(calls[0].url, /tts-b\.example\.test/);
});

test('TTS 主备：全部不健康 502，无 tts 目标 404（AC-11）', async () => {
  const first = ttsResource({ provider: '', baseUrl: 'https://tts-a.example.test' });
  const second = ttsResource({ provider: '', baseUrl: 'https://tts-b.example.test' });
  const aggregate = agg([
    targetOf(first, first.ai.models[0]),
    targetOf(second, second.ai.models[0]),
  ]);
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response('');
  };
  await assert.rejects(
    () =>
      handleAudioSpeechRequest({
        res: fakeRes(),
        aggregate,
        body: speechBody('any'),
        clientHeaders: {},
      }),
    (err) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 502);
      assert.equal(err.extra?.error?.code, 'tts_resource_needs_resave');
      assert.match(err.message, /缺少上游供应商（provider）/, '原因文本只含固定原因');
      assert.ok(!err.message.includes('example.test'), '原因文本不得包含上游地址');
      assert.ok(!err.message.includes('mode-upstream-key'), '原因文本不得包含上游密钥');
      return true;
    },
  );
  assert.equal(calls, 0);

  const chat = addAi({ models: [row('chat-only-up', ['chat-only-name'])] });
  const chatOnly = agg([targetOf(chat, chat.ai.models[0])]);
  await assert.rejects(
    () =>
      handleAudioSpeechRequest({
        res: fakeRes(),
        aggregate: chatOnly,
        body: speechBody('any'),
        clientHeaders: {},
      }),
    (err) => err instanceof HttpError && err.status === 404 && /未配置TTS模型/.test(err.message),
  );
});

test('TTS 常规：仍按名称缩小作用域，未命中由路由 404（AC-11）', async () => {
  const broken = ttsResource({ provider: '', baseUrl: 'https://tts-a.example.test' });
  const healthy = ttsResource({ provider: 'openai', baseUrl: 'https://tts-b.example.test' });
  const aggregate = agg(
    [targetOf(broken, broken.ai.models[0]), targetOf(healthy, healthy.ai.models[0])],
    'regular',
  );
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response('');
  };
  await assert.rejects(
    () =>
      handleAudioSpeechRequest({
        res: fakeRes(),
        aggregate,
        body: speechBody('tts-name-a'),
        clientHeaders: {},
      }),
    (err) =>
      err instanceof HttpError &&
      err.status === 502 &&
      err.extra?.error?.code === 'tts_resource_needs_resave',
    '常规命中失败目标仍 502',
  );
  await assert.rejects(
    () =>
      handleAudioSpeechRequest({
        res: fakeRes(),
        aggregate,
        body: speechBody('ghost-name'),
        clientHeaders: {},
      }),
    (err) => err instanceof HttpError && err.status === 404,
    '常规未命中由路由 404',
  );
  assert.equal(calls, 0);
});

test('保存：主备隐藏字段不阻断，常规严格校验（AC-19）', () => {
  const resource = addAi({ models: [row('save-up', ['save-name'])] });
  const base = { resourceId: resource.id, model: 'save-up', type: 'chat' };
  const primary = normalizeAggregateInput({
    name: '主备保存',
    slug: 'save-primary',
    kind: 'ai',
    config: { mode: 'primary_backup', targets: [{ ...base, priority: 0, weight: 200 }] },
  });
  assert.deepEqual(primary.errors, [], '主备下隐藏字段不产生阻断错误');
  assert.deepEqual(primary.value.config.targets[0].priority, 10, '非法值静默归一为默认 10');
  assert.deepEqual(primary.value.config.targets[0].weight, 10);

  const kept = normalizeAggregateInput({
    name: '主备保留',
    slug: 'save-primary-kept',
    kind: 'ai',
    config: { mode: 'primary_backup', targets: [{ ...base, priority: 35, weight: 70 }] },
  });
  assert.deepEqual(kept.errors, []);
  const resolved = resolveAggregateTargets(kept.value.config, findResourceById);
  assert.deepEqual(
    resolved.targets.map((target) => [target.priority, target.weight]),
    [[35, 70]],
    '合法原值保留，切到常规立即生效',
  );

  const regular = normalizeAggregateInput({
    name: '常规保存',
    slug: 'save-regular',
    kind: 'ai',
    config: { mode: 'regular', targets: [{ ...base, priority: 0, weight: 200 }] },
  });
  assert.match(regular.errors.join('\n'), /优先级需为 1–100 的整数/);
  assert.match(regular.errors.join('\n'), /权重需为 1–100 的整数/);
});

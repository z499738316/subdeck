import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-nonchat-'));
process.env.DATA_DIR = dataDir;

const {
  AiUpstreamError,
  handleEmbeddingsRequest,
  handleImageGenerationRequest,
  handleModerationRequest,
  handleRerankRequest,
  resetAiGatewayState,
  resetUpstreamKeyState,
  resolveNonChatCandidates,
  signVideoId,
  decodeVideoId,
  verifyVideoId,
} = await import('../src/modules/ai-gateway/service.js');
const { db, insertResource } = await import('../src/db.js');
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
  globalThis.fetch = originalFetch;
});

let counter = 0;
function addResource({
  modelType,
  model,
  endpoints,
  key = 'test-upstream-key',
  auth = 'auto',
  typeConfig = {},
}) {
  counter += 1;
  return insertResource({
    slug: `nonchat-${counter}`,
    name: `非对话 ${counter}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    aiKeyCipher: key ? encryptSecret(key) : '',
    ai: {
      protocol: 'openai',
      modelType,
      endpoints,
      baseUrl: 'https://1.1.1.1',
      model,
      auth: auth === 'none' ? 'none' : 'auto',
      allowPrivate: false,
      capabilities: ['text'],
      typeConfig,
      limits: {},
    },
  });
}

function aggregate(resources, config = {}) {
  return {
    id: 900 + counter,
    name: '非对话聚合',
    slug: 'nonchat-gw',
    kind: 'ai',
    enabled: true,
    config: {
      mode: 'primary_backup',
      targets: resources.map((item) => ({
        resourceId: item.id,
        model: item.ai.model,
        type: item.ai.modelType,
        priority: 10,
        weight: 10,
      })),
      scene: 'all',
      ...config,
    },
  };
}

function fakeRes() {
  return {
    status: 0,
    headers: null,
    chunks: [],
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    end(chunk = '') {
      if (chunk) this.chunks.push(Buffer.from(chunk));
      this.ended = true;
    },
    write(chunk) {
      this.chunks.push(Buffer.from(chunk));
      return true;
    },
    on() {},
    once() {},
    destroy() {},
    writableEnded: false,
  };
}

function resText(res) {
  return Buffer.concat(res.chunks).toString('utf8');
}

function jsonResponse(value, status = 200) {
  const text = JSON.stringify(value);
  return new Response(text, {
    status,
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) },
  });
}

function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler({ url: String(url), init });
  };
  return calls;
}

const embeddings = () => [
  { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
];

test('embeddings：请求体与响应原样直通，Bearer Key 到达上游，prompt_tokens 入账', async () => {
  const resource = addResource({
    modelType: 'embedding',
    model: 'bge-m3',
    endpoints: embeddings(),
  });
  const agg = aggregate([resource]);
  const usage = [];
  const calls = stubFetch(() =>
    jsonResponse({
      object: 'list',
      data: [{ object: 'embedding', index: 0, embedding: [0.25, -1.5] }],
      model: 'bge-m3',
      usage: { prompt_tokens: 3, total_tokens: 3 },
    })
  );
  const res = fakeRes();
  await handleEmbeddingsRequest({
    res,
    aggregate: agg,
    body: { model: 'bge-m3', input: ['甲', '乙'] },
    clientHeaders: {},
    signal: undefined,
    onUsage: (value) => usage.push(value),
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://1.1.1.1/v1/embeddings');
  assert.equal(calls[0].init.headers.authorization, 'Bearer test-upstream-key');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    model: 'bge-m3',
    input: ['甲', '乙'],
  });
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(resText(res)), {
    object: 'list',
    data: [{ object: 'embedding', index: 0, embedding: [0.25, -1.5] }],
    model: 'bge-m3',
    usage: { prompt_tokens: 3, total_tokens: 3 },
  });
  assert.equal(usage[0].inputTokens, 3);
});

test('rerank：上游只返回 results 时不因缺 model/object 报错，tokens 入账', async () => {
  const resource = addResource({
    modelType: 'rerank',
    model: 'bge-reranker-v2-m3',
    endpoints: [{ type: 'jina-rerank', path: '/v1/rerank', method: 'POST' }],
  });
  const agg = aggregate([resource]);
  const usage = [];
  const calls = stubFetch(() =>
    jsonResponse({
      results: [
        { index: 0, relevance_score: 0.9 },
        { index: 1, relevance_score: 0.1 },
      ],
      usage: { prompt_tokens: 12 },
    })
  );
  const res = fakeRes();
  await handleRerankRequest({
    res,
    aggregate: agg,
    body: { model: 'bge-reranker-v2-m3', query: '甲', documents: ['甲', '乙'] },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });
  assert.deepEqual(JSON.parse(calls[0].init.body).documents, ['甲', '乙']);
  assert.equal(res.status, 200);
  assert.equal(JSON.parse(resText(res)).results.length, 2);
  assert.equal(usage[0].inputTokens, 12);
});

test('image：张数优先响应 data.length，缺失时回退请求 n', async () => {
  const resource = addResource({
    modelType: 'image',
    model: 'flux',
    endpoints: [{ type: 'image-generation', path: '/v1/images/generations', method: 'POST' }],
  });
  const agg = aggregate([resource]);
  const usage = [];
  stubFetch(() => jsonResponse({ created: 1, data: [{ url: 'https://img/1' }] }));
  const res = fakeRes();
  await handleImageGenerationRequest({
    res,
    aggregate: agg,
    body: { model: 'flux', prompt: '猫', n: 2 },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });
  assert.equal(usage[0].detail.units.images, 1);
  assert.equal(usage[0].record, true);

  stubFetch(() => jsonResponse({ created: 1, data: [{ url: 'a' }, { url: 'b' }] }));
  const res2 = fakeRes();
  await handleImageGenerationRequest({
    res: res2,
    aggregate: agg,
    body: { model: 'flux', prompt: '猫', n: 2 },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });
  assert.equal(usage[1].detail.units.images, 2);
});

test('moderation：有 usage 记 token，无 usage 记 1 次并标估算', async () => {
  const resource = addResource({
    modelType: 'moderation',
    model: 'omni-moderation',
    endpoints: [{ type: 'moderation', path: '/v1/moderations', method: 'POST' }],
  });
  const agg = aggregate([resource]);
  const usage = [];
  stubFetch(() => jsonResponse({ results: [{ flagged: false }], usage: { prompt_tokens: 7 } }));
  await handleModerationRequest({
    res: fakeRes(),
    aggregate: agg,
    body: { model: 'omni-moderation', input: 'hello' },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });
  assert.equal(usage[0].inputTokens, 7);

  stubFetch(() => jsonResponse({ results: [{ flagged: false }] }));
  await handleModerationRequest({
    res: fakeRes(),
    aggregate: agg,
    body: { model: 'omni-moderation', input: 'hello' },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });
  assert.equal(usage[1].detail.units.requests, 1);
  assert.equal(usage[1].detail.usage_estimated, true);
  assert.equal(usage[1].record, true);
});

test('模型解析：主备忽略名称；常规跨类型/未知 model 404', () => {
  const chat = addResource({
    modelType: 'chat',
    model: 'chat-model',
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  });
  const embedding = addResource({
    modelType: 'embedding',
    model: 'bge-m3',
    endpoints: embeddings(),
  });
  const primary = aggregate([chat, embedding]);
  const regular = aggregate([chat, embedding], { mode: 'regular' });
  const args = {
    modelTypes: ['embedding'],
    endpointType: 'embeddings',
    entryLabel: '向量',
  };

  // 主备：省略、任意、跨类型名称都取该类型 targets[] 顺序，不 404。
  for (const model of ['', 'bge-m3', 'chat-model', 'not-in-pool']) {
    assert.deepEqual(
      resolveNonChatCandidates(primary, { ...args, model }).map((item) => item.id),
      [embedding.id],
      `主备名称「${model}」不参与筛选`
    );
  }

  // 常规：精确匹配；跨类型/未知按未命中 404。
  assert.throws(
    () => resolveNonChatCandidates(regular, { ...args, model: 'chat-model' }),
    (err) => err instanceof HttpError && err.status === 404 && /不在该聚合的模型池中/.test(err.message)
  );
  assert.throws(
    () => resolveNonChatCandidates(regular, { ...args, model: 'not-in-pool' }),
    (err) => err instanceof HttpError && err.status === 404
  );
  const list = resolveNonChatCandidates(regular, { ...args, model: 'bge-m3' });
  assert.deepEqual(list.map((item) => item.id), [embedding.id]);
});

test('模型解析：主备忽略名称，常规精确过滤，无该类型目标 404', () => {
  const embedding = addResource({
    modelType: 'embedding',
    model: 'bge-m3',
    endpoints: embeddings(),
  });
  const chat = addResource({
    modelType: 'chat',
    model: 'chat-model',
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
  });
  const first = aggregate([embedding], { mode: 'primary_backup' });
  for (const model of ['', 'bge-m3', '任意值']) {
    const list = resolveNonChatCandidates(first, {
      model,
      modelTypes: ['embedding'],
      endpointType: 'embeddings',
      entryLabel: '向量',
    });
    assert.deepEqual(list.map((item) => item.id), [embedding.id]);
  }

  const regular = aggregate([embedding], { mode: 'regular' });
  assert.throws(
    () =>
      resolveNonChatCandidates(regular, {
        model: '任意值',
        modelTypes: ['embedding'],
        endpointType: 'embeddings',
        entryLabel: '向量',
      }),
    (err) => err instanceof HttpError && err.status === 404
  );
  assert.deepEqual(
    resolveNonChatCandidates(regular, {
      model: '',
      modelTypes: ['embedding'],
      endpointType: 'embeddings',
      entryLabel: '向量',
    }).map((item) => item.id),
    [embedding.id],
    '常规缺 model 使用该类型全部兼容目标'
  );

  const noCompatible = aggregate([chat], { mode: 'primary_backup' });
  assert.throws(
    () =>
      resolveNonChatCandidates(noCompatible, {
        model: 'chat-model',
        modelTypes: ['embedding'],
        endpointType: 'embeddings',
        entryLabel: '向量',
      }),
    (err) => err instanceof HttpError && err.status === 404 && /未配置向量模型/.test(err.message)
  );
});

async function runEmbeddingsUpstream500And429(agg) {
  stubFetch(() =>
    new Response(JSON.stringify({ error: { message: 'boom' } }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    })
  );
  await assert.rejects(
    handleEmbeddingsRequest({
      res: fakeRes(),
      aggregate: agg,
      body: { model: 'bge-m3', input: 'x' },
      clientHeaders: {},
    }),
    (err) => err instanceof AiUpstreamError && err.status === 502 && err.upstreamStatus === 500
  );

  // 1a：5xx 会让目标/唯一密钥冷却 15s；本用例只验证状态映射，先清冷却。
  db.exec("UPDATE ai_upstream_keys SET cooldown_until = NULL, failure_count = 0, last_error_code = ''");
  resetUpstreamKeyState();
  resetAiGatewayState();
  stubFetch(() =>
    new Response(JSON.stringify({ error: { message: 'rate' } }), {
      status: 429,
      headers: { 'content-type': 'application/json' },
    })
  );
  await assert.rejects(
    handleEmbeddingsRequest({
      res: fakeRes(),
      aggregate: agg,
      body: { model: 'bge-m3', input: 'x' },
      clientHeaders: {},
    }),
    (err) => err instanceof AiUpstreamError && err.status === 429
  );
}

test('上游错误：保留 4xx 状态码与脱敏错误体，5xx 统一 502', async () => {
  const resource = addResource({
    modelType: 'embedding',
    model: 'bge-m3',
    endpoints: embeddings(),
  });
  const agg = aggregate([resource]);

  stubFetch(() =>
    new Response(JSON.stringify({ error: { message: 'bad input test-upstream-key' } }), {
      status: 404,
      headers: { 'content-type': 'application/json' },
    })
  );
  await assert.rejects(
    handleEmbeddingsRequest({
      res: fakeRes(),
      aggregate: agg,
      body: { model: 'bge-m3', input: 'x' },
      clientHeaders: {},
    }),
    (err) => {
      assert.ok(err instanceof AiUpstreamError);
      assert.equal(err.status, 404);
      assert.equal(err.upstreamStatus, 404);
      assert.ok(!err.detail.includes('test-upstream-key'));
      return true;
    }
  );

  // 404 也会让目标/密钥进入短冷却；本用例只验证状态映射，先清冷却。
  db.exec("UPDATE ai_upstream_keys SET cooldown_until = NULL, failure_count = 0, last_error_code = ''");
  resetUpstreamKeyState();
  resetAiGatewayState();
  await runEmbeddingsUpstream500And429(agg);
});

test('视频签名 ID：可解码、篡改与跨聚合/停用/旧前缀均无效', () => {
  const video = addResource({
    modelType: 'video',
    model: 'sora',
    endpoints: [{ type: 'openai-video', path: '/v1/videos', method: 'POST' }],
  });
  const agg = aggregate([video], { scene: 'video' });
  const token = signVideoId(video.id, 'upstream-video-1', 1_700_000_000_000);
  assert.match(token, /^sdv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/);
  const decoded = decodeVideoId(token);
  assert.deepEqual(Object.keys(decoded).sort(), ['r', 't', 'u']);
  assert.equal(decoded.r, video.id);
  assert.equal(decoded.u, 'upstream-video-1');

  const [prefix, payload, sig] = token.split('.');
  const tamperedPayload = `${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}`;
  assert.equal(decodeVideoId(`${prefix}.${tamperedPayload}.${sig}`), null);
  const tamperedSig = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`;
  assert.equal(decodeVideoId(`${prefix}.${payload}.${tamperedSig}`), null);
  assert.equal(decodeVideoId(''), null);
  assert.equal(decodeVideoId('sdv1-1-2'), null);
  assert.equal(decodeVideoId('sdv1'), null);

  assert.ok(verifyVideoId(token, agg));
  assert.equal(verifyVideoId(token, { ...agg, config: { ...agg.config, targets: [] } }), null);

  db.prepare('UPDATE resources SET enabled = 0 WHERE id = ?').run(video.id);
  assert.equal(verifyVideoId(token, agg), null);
});

test('image：n 非法/超硬上限 400 且不触达上游；响应张数超上限按 10 计并标估算', async () => {
  const resource = addResource({
    modelType: 'image',
    model: 'flux',
    endpoints: [{ type: 'image-generation', path: '/v1/images/generations', method: 'POST' }],
  });
  const agg = aggregate([resource]);
  const badCalls = stubFetch(() => {
    throw new Error('非法 n 不应触达上游');
  });
  for (const n of [0, -1, 1.5, 11, 1e300, Number.NaN, Number.POSITIVE_INFINITY]) {
    await assert.rejects(
      handleImageGenerationRequest({
        res: fakeRes(),
        aggregate: agg,
        body: { model: 'flux', prompt: '猫', n },
        clientHeaders: {},
      }),
      (err) => err instanceof HttpError && err.status === 400
    );
  }
  assert.equal(badCalls.length, 0);

  // 响应 data 数组超过硬上限：只按 10 张计费并标记估算。
  stubFetch(() =>
    jsonResponse({
      created: 1,
      data: Array.from({ length: 20 }, (_, index) => ({ url: `https://img/${index}` })),
    })
  );
  const usage = [];
  await handleImageGenerationRequest({
    res: fakeRes(),
    aggregate: agg,
    body: { model: 'flux', prompt: '猫', n: 1 },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });
  assert.equal(usage[0].detail.units.images, 10);
  assert.equal(usage[0].detail.usage_estimated, true);
});

test('image：类型配置 maxImages 是单次请求上限，超过 400 且不触达上游', async () => {
  const resource = addResource({
    modelType: 'image',
    model: 'flux',
    endpoints: [{ type: 'image-generation', path: '/v1/images/generations', method: 'POST' }],
    typeConfig: { maxImages: 2 },
  });
  const calls = stubFetch(() => {
    throw new Error('超过 maxImages 不应触达上游');
  });
  await assert.rejects(
    handleImageGenerationRequest({
      res: fakeRes(),
      aggregate: aggregate([resource]),
      body: { model: 'flux', prompt: '猫', n: 3 },
      clientHeaders: {},
    }),
    (err) => err instanceof HttpError && err.status === 400 && /最多生成 2 张/.test(err.message)
  );
  assert.equal(calls.length, 0);
});

test('embedding/rerank：上游无 usage 时标记 estimated_requests', async () => {
  const embedding = addResource({
    modelType: 'embedding',
    model: 'bge-m3',
    endpoints: embeddings(),
  });
  stubFetch(() =>
    jsonResponse({ object: 'list', data: [{ object: 'embedding', index: 0, embedding: [0.1] }] })
  );
  const embeddingUsage = [];
  await handleEmbeddingsRequest({
    res: fakeRes(),
    aggregate: aggregate([embedding], { strategy: 'first' }),
    body: { model: 'bge-m3', input: '你好' },
    clientHeaders: {},
    onUsage: (value) => embeddingUsage.push(value),
  });
  assert.equal(embeddingUsage[0].detail.units.requests, 1);
  assert.equal(embeddingUsage[0].detail.usage_estimated, true);

  const rerank = addResource({
    modelType: 'rerank',
    model: 'bge-reranker-v2-m3',
    endpoints: [{ type: 'jina-rerank', path: '/v1/rerank', method: 'POST' }],
  });
  stubFetch(() => jsonResponse({ results: [{ index: 0, relevance_score: 0.9 }] }));
  const rerankUsage = [];
  await handleRerankRequest({
    res: fakeRes(),
    aggregate: aggregate([rerank], { strategy: 'first' }),
    body: { model: 'bge-reranker-v2-m3', query: '甲', documents: ['甲'] },
    clientHeaders: {},
    onUsage: (value) => rerankUsage.push(value),
  });
  assert.equal(rerankUsage[0].detail.units.requests, 1);
  assert.equal(rerankUsage[0].detail.usage_estimated, true);
});

/*
 * AI 聚合目标语义契约（AC-02/AC-03，2026-11-29 修订）：
 * - 目标唯一解析/失效；
 * - primary_backup 忽略客户端名称、纯 targets 顺序；regular 名称精确匹配 +
 *   优先级分层 + 同层权重抽样；
 * - 跨类型不回退、错误矩阵；冷却严格排除；/v1/models 与 /info 只暴露公开口径；
 *   日志目标上下文。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-targets-'));
process.env.DATA_DIR = dataDir;

const {
  buildChatCandidates,
  buildNonChatCandidates,
  gatewayModelList,
  resetAiGatewayState,
  resetUpstreamKeyState,
  sendGatewayInfo,
  setAiGatewayRandomSource,
  setCooldownUntil,
  recordAiUsage,
  requestWithFailover,
} = await import('../src/modules/ai-gateway/service.js');
const { aiModelRows } = await import('../src/shared/ai/models.js');
const { normalizeAggregateInput } = await import('../src/aggregates.js');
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
  resetUpstreamKeyState();
  globalThis.fetch = originalFetch;
});

let seq = 0;
function addModel({
  name = `模型 ${seq + 1}`,
  models = [],
  type = 'chat',
  resourceEnabled = true,
  key = 'target-upstream-key',
  endpoints,
} = {}) {
  seq += 1;
  const rows =
    models.length > 0
      ? models
      : [{ model: `up-${seq}`, mappings: [`pub-${seq}`], type, enabled: true }];
  return insertResource({
    slug: `target-${seq}`,
    name,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: resourceEnabled,
    aiKeyCipher: key ? encryptSecret(key) : '',
    ai: {
      protocol: 'anthropic',
      ...(endpoints ? { endpoints } : {}),
      baseUrl: 'https://1.1.1.1',
      model: rows[0].model,
      models: rows,
      auth: 'x-api-key',
      allowPrivate: false,
    },
  });
}

let aggregateSeq = 0;
function aiAggregate(targets, { mode = 'primary_backup', scene, name } = {}) {
  aggregateSeq += 1;
  return {
    id: 700000 + aggregateSeq,
    name: name || `目标聚合 ${aggregateSeq}`,
    slug: `target-agg-${aggregateSeq}`,
    kind: 'ai',
    enabled: true,
    // scene 仅在兼容性用例里显式传入，用于证明旧值被忽略。
    config: { mode, targets, ...(scene === undefined ? {} : { scene }) },
  };
}

function targetOf(resource, row, priority = 10, weight = 10) {
  return {
    resourceId: resource.id,
    model: row.model,
    type: row.type,
    priority,
    weight,
  };
}

function candidateIds(candidates) {
  return candidates.map((candidate) => candidate.target.resourceId);
}

test('normalize 拒绝无法唯一定位或重复的目标', () => {
  const duplicateRows = addModel({
    models: [
      { model: 'up-dup', mappings: ['pub-dup'], type: 'chat', enabled: true },
      { model: 'up-dup', mappings: ['pub-dup-2'], type: 'chat', enabled: true },
    ],
  });
  const ambiguous = normalizeAggregateInput({
    name: '歧义目标',
    slug: 'ambiguous-target',
    kind: 'ai',
    config: {
      targets: [{ resourceId: duplicateRows.id, model: 'up-dup', type: 'chat' }],
    },
  });
  assert.match(ambiguous.errors.join('\n'), /目标 #1 已失效，请移除或修复（存在多条同模型同类型行/);

  const model = addModel({
    models: [{ model: 'up-a', mappings: ['pub-a'], type: 'chat', enabled: true }],
  });
  const target = { resourceId: model.id, model: 'up-a', type: 'chat', priority: 10, weight: 10 };
  const duplicated = normalizeAggregateInput({
    name: '重复目标',
    slug: 'duplicate-target',
    kind: 'ai',
    config: { targets: [target, { ...target }] },
  });
  assert.match(duplicated.errors.join('\n'), /同一目标不能重复添加/);
});

function seedPriorityTargets() {
  const alphaHigh = addModel({
    name: 'Alpha 高优先级',
    models: [{ model: 'up-a-high', mappings: ['pub-alpha'], type: 'chat', enabled: true }],
  });
  const alphaLow = addModel({
    name: 'Alpha 低优先级',
    models: [{ model: 'up-a-low', mappings: ['pub-alpha'], type: 'chat', enabled: true }],
  });
  const beta = addModel({
    name: 'Beta',
    models: [{ model: 'up-b', mappings: ['pub-beta'], type: 'chat', enabled: true }],
  });
  return { alphaHigh, alphaLow, beta };
}

test('primary_backup：忽略客户端名称，纯 targets 顺序（priority 不参与）', () => {
  const { alphaHigh, alphaLow, beta } = seedPriorityTargets();
  const aggregate = aiAggregate([
    targetOf(alphaLow, alphaLow.ai.models[0], 5),
    targetOf(beta, beta.ai.models[0], 5),
    targetOf(alphaHigh, alphaHigh.ai.models[0], 50),
  ]);
  const ordered = [alphaLow.id, beta.id, alphaHigh.id];
  assert.deepEqual(
    candidateIds(buildChatCandidates(aggregate, { clientModel: 'pub-alpha' })),
    ordered,
    'priority 50 也在最后；顺序完全由 targets 决定',
  );
  assert.deepEqual(
    candidateIds(buildChatCandidates(aggregate, { clientModel: 'not-in-any-mapping' })),
    ordered,
    '名称未命中仍返回全部同类型目标',
  );
  assert.deepEqual(
    candidateIds(buildChatCandidates(aggregate, { clientModel: 'pub-beta' })),
    ordered,
    '传第二目标对外名也不改变顺序',
  );
  assert.deepEqual(candidateIds(buildChatCandidates(aggregate, {})), ordered);
});

test('regular：高优先级层永远先；同层按权重不放回抽样', () => {
  const high = addModel({
    models: [{ model: 'up-high', mappings: ['pub-shared'], type: 'chat', enabled: true }],
  });
  const heavy = addModel({
    models: [{ model: 'up-heavy', mappings: ['pub-shared'], type: 'chat', enabled: true }],
  });
  const light = addModel({
    models: [{ model: 'up-light', mappings: ['pub-shared'], type: 'chat', enabled: true }],
  });
  const aggregate = aiAggregate(
    [
      targetOf(high, high.ai.models[0], 20, 1),
      targetOf(heavy, heavy.ai.models[0], 10, 70),
      targetOf(light, light.ai.models[0], 10, 30),
    ],
    { mode: 'regular' },
  );
  try {
    setAiGatewayRandomSource(() => 0);
    assert.deepEqual(candidateIds(buildChatCandidates(aggregate, { clientModel: 'pub-shared' })), [
      high.id,
      heavy.id,
      light.id,
    ]);
    setAiGatewayRandomSource(() => 0.99);
    assert.deepEqual(candidateIds(buildChatCandidates(aggregate, { clientModel: 'pub-shared' })), [
      high.id,
      light.id,
      heavy.id,
    ]);
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('类型隔离：无该类型目标 404；不跨类型回退', () => {
  const chat = addModel();
  const embedding = addModel({
    type: 'embedding',
    models: [{ model: 'up-emb', mappings: ['pub-emb'], type: 'embedding', enabled: true }],
  });
  const chatOnly = aiAggregate([targetOf(chat, chat.ai.models[0])]);
  assert.throws(
    () =>
      buildNonChatCandidates(chatOnly, {
        model: 'pub-emb',
        types: ['embedding'],
        endpointTypes: ['embeddings'],
        entryLabel: '向量',
      }),
    (err) => err instanceof HttpError && err.status === 404 && /未配置向量模型/.test(err.message),
  );
  const embOnly = aiAggregate([targetOf(embedding, embedding.ai.models[0])]);
  assert.throws(
    () => buildChatCandidates(embOnly, { clientModel: 'pub-emb' }),
    (err) => err instanceof HttpError && err.status === 404 && /未配置对话模型/.test(err.message),
  );
});

test('model_not_found：仅常规未命中 404；主备未知名称照常路由', () => {
  const model = addModel();
  const regular = aiAggregate([targetOf(model, model.ai.models[0])], { mode: 'regular' });
  for (const inbound of ['openai', 'responses', 'responses-compact']) {
    assert.throws(
      () => buildChatCandidates(regular, { clientModel: 'missing', inbound }),
      (err) => err.status === 404 && err.extra?.error?.code === 'model_not_found',
    );
  }
  assert.throws(
    () => buildChatCandidates(regular, { clientModel: 'missing', inbound: 'anthropic' }),
    (err) => err.status === 404 && !Object.hasOwn(err.extra || {}, 'error'),
  );
  // 主备：同一未命中名称不再 404，也不再带 model_not_found。
  const primary = aiAggregate([targetOf(model, model.ai.models[0])]);
  assert.deepEqual(candidateIds(buildChatCandidates(primary, { clientModel: 'missing' })), [
    model.id,
  ]);
});

test('停用/无密钥/冷却 → 503；冷却目标不再发请求', async () => {
  const disabled = addModel({ resourceEnabled: false });
  const noKey = addModel({ key: '' });
  const cooling = addModel();
  const aggregate = aiAggregate([
    targetOf(disabled, disabled.ai.models[0]),
    targetOf(noKey, noKey.ai.models[0]),
    targetOf(cooling, cooling.ai.models[0]),
  ]);
  setCooldownUntil(cooling.id, Date.now() + 60_000);
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return new Response('{}', { status: 200 });
  };
  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: { max_tokens: 8, messages: [] },
        stream: false,
      }),
    (err) => err instanceof HttpError && err.status === 503,
  );
  assert.equal(calls, 0, '全部不可用时 0 次上游');
});

test('端点全不兼容沿用 400 文案', () => {
  const anthropicOnly = addModel({
    models: [{ model: 'up-a', mappings: ['pub-a'], type: 'chat', enabled: true }],
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
  });
  const aggregate = aiAggregate([targetOf(anthropicOnly, anthropicOnly.ai.models[0])]);
  assert.throws(
    () => buildChatCandidates(aggregate, { clientModel: 'pub-a', inbound: 'responses' }),
    (err) => err instanceof HttpError && err.status === 400 && /Responses 端点/.test(err.message),
  );
});

test('/v1/models 合并端点、不按类型过滤、排除停用行与无密钥', () => {
  const multi = addModel({
    name: '多行模型',
    models: [
      {
        model: 'up-chat',
        mappings: ['shared', 'chat-only'],
        type: 'chat',
        enabled: true,
        endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
      },
      {
        model: 'up-openai',
        mappings: ['shared'],
        type: 'chat',
        enabled: true,
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      },
      {
        model: 'up-off',
        mappings: ['off-alias'],
        type: 'chat',
        enabled: false,
        endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
      },
    ],
  });
  const embedding = addModel({
    type: 'embedding',
    models: [{ model: 'up-emb', mappings: ['emb-alias'], type: 'embedding', enabled: true }],
  });
  const noKey = addModel({ key: '' });
  const aggregate = aiAggregate(
    [
      targetOf(multi, multi.ai.models[0]),
      targetOf(multi, multi.ai.models[1]),
      targetOf(multi, multi.ai.models[2]),
      targetOf(embedding, embedding.ai.models[0]),
      targetOf(noKey, noKey.ai.models[0]),
    ],
    { scene: 'chat' },
  );
  const models = gatewayModelList(aggregate);
  const byId = new Map(models.map((item) => [item.id, item]));
  assert.deepEqual([...byId.keys()].sort(), ['chat-only', 'emb-alias', 'shared']);
  assert.deepEqual([...byId.get('shared').supported_endpoint_types].sort(), [
    'anthropic',
    'openai',
  ]);
  assert.equal(byId.has('off-alias'), false);
  assert.equal(byId.has(noKey.ai.models[0].mappings[0]), false);
});

function mockResponse() {
  return {
    statusCode: 0,
    headers: null,
    body: '',
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers;
    },
    end(body) {
      this.body += body;
    },
  };
}

test('/info 返回多类型入口与 targets 摘要，不泄露内部字段', () => {
  const chat = addModel();
  const embedding = addModel({
    type: 'embedding',
    models: [{ model: 'up-emb', mappings: ['pub-emb'], type: 'embedding', enabled: true }],
  });
  const aggregate = aiAggregate(
    [targetOf(chat, chat.ai.models[0]), targetOf(embedding, embedding.ai.models[0])],
    { mode: 'regular', scene: 'all' },
  );
  const res = mockResponse();
  sendGatewayInfo(res, aggregate);
  const info = JSON.parse(res.body);
  assert.equal(info.mode, 'regular');
  assert.equal(Object.hasOwn(info, 'scene'), false, '旧 scene 不出现在公开 info');
  assert.deepEqual(info.targets, [
    { name: chat.ai.models[0].mappings[0], type: 'chat' },
    { name: 'pub-emb', type: 'embedding' },
  ]);
  assert.ok(info.endpoints.chat_completions);
  assert.ok(info.endpoints.embeddings);
  assert.equal(info.endpoints.models, `/cc/${aggregate.slug}/v1/models`);
  for (const key of [
    'priority',
    'weight',
    'healthy',
    'cooldown',
    'models',
    'strategy',
    'failover',
  ]) {
    assert.equal(Object.hasOwn(info, key), false, key);
  }
});

test('故障转移日志上下文：model/upstream_model/target 字段', async () => {
  const first = addModel({
    models: [{ model: 'up-first', mappings: ['pub-shared'], type: 'chat', enabled: true }],
  });
  const second = addModel({
    models: [{ model: 'up-second', mappings: ['pub-shared'], type: 'chat', enabled: true }],
  });
  const aggregate = aiAggregate(
    [targetOf(first, first.ai.models[0], 20, 80), targetOf(second, second.ai.models[0], 10, 20)],
    { mode: 'regular' },
  );
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return new Response('{"error":{}}', { status: 500 });
    return new Response('{"ok":true}', { status: 200 });
  };
  const seen = [];
  const result = await requestWithFailover(aggregate, {
    body: { model: 'pub-shared', max_tokens: 8, messages: [] },
    stream: false,
    onUpstream: (info) => seen.push(info),
  });
  assert.equal(result.resource.id, second.id);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].model, 'pub-shared');
  assert.equal(seen[0].upstreamModel, 'up-second');
  assert.equal(seen[0].targetType, 'chat');
  assert.equal(seen[0].mode, 'regular');
  assert.equal(seen[0].priority, 10);
  assert.equal(seen[0].weight, 20);
});

test('访问日志 detail 增 target_type/mode/priority/weight', async () => {
  const { setUpstreamContext } = await import('../src/modules/ai-gateway/public/usage-context.js');
  let captured = null;
  setUpstreamContext(
    {},
    {
      resource: { id: 12, name: '上游模型', slug: 'upstream-model' },
      model: 'pub-shared',
      upstreamModel: 'up-shared',
      protocol: 'anthropic',
      endpointType: 'anthropic',
      targetType: 'chat',
      mode: 'regular',
      priority: 10,
      weight: 20,
    },
    (_res, value) => {
      captured = value;
    },
  );
  assert.equal(captured.detail.model, 'pub-shared');
  assert.equal(captured.detail.upstream_resource, '上游模型');
  assert.equal(captured.detail.target_type, 'chat');
  assert.equal(captured.detail.mode, 'regular');
  assert.equal(captured.detail.priority, 10);
  assert.equal(captured.detail.weight, 20);
  assert.equal(captured.detail.endpoint_type, 'anthropic');
});

test('计费按命中目标行 pricing，而不是同映射的第一行', () => {
  const rows = [
    {
      model: 'up-cheap',
      mappings: ['pub-shared'],
      type: 'chat',
      enabled: true,
      pricing: { configured: true, mode: 'per_request', request: 0.01 },
    },
    {
      model: 'up-pricey',
      mappings: ['pub-shared'],
      type: 'chat',
      enabled: true,
      pricing: { configured: true, mode: 'per_request', request: 0.05 },
    },
  ];
  const resource = addModel({ name: '计费行模型', models: rows });
  const hitRow = aiModelRows(resource.ai)[1];
  const result = recordAiUsage({
    resource,
    model: 'pub-shared',
    row: hitRow,
    usage: { inputTokens: 0, outputTokens: 0 },
  });
  assert.equal(Number(result.cost.toFixed(4)), 0.05);
});

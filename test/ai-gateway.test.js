import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-gateway-test-'));
process.env.DATA_DIR = dataDir;
// 默认行为测试不依赖开发机上的 AI_THINKING_MODE。
delete process.env.AI_THINKING_MODE;

const {
  AiUpstreamError,
  collectGatewayTokens,
  handleCountTokensRequest,
  handleChatCompletionsRequest,
  handleMessagesRequest,
  isSseKeepAliveFrame,
  isNormalStrategy,
  listAiAggregateModels,
  normalCandidates,
  normalizeClientModel,
  orderCandidates,
  readResponseText,
  requestWithFailover,
  resetAiGatewayState,
  sanitizeOpenAiErrorChunk,
  sanitizeSseErrorBlock,
  sanitizeUpstreamError,
  sendAnthropicError,
  sendGatewayInfo,
  sendModel,
  sendModels,
  setAiGatewayRandomSource,
  setGatewayRequestId,
  testAiUpstream,
  upstreamSecretCandidates,
  validateAnthropicMessagesBody,
} = await import('../src/modules/ai-gateway/service.js');
const { estimateAnthropicTokens, hasMeaningfulUpstreamError } =
  await import('../src/shared/ai/protocol/index.js');
const { normalizeAggregateInput, insertAggregate } = await import('../src/aggregates.js');
const { normalizeAiBudget } = await import('../src/shared/ai/budget-config.js');
const { recordAiUsage } = await import('../src/modules/ai-gateway/usage/index.js');
const { createUpstreamKey, markUpstreamKeyFailure, resetUpstreamKeyState, selectUpstreamKeys } =
  await import('../src/modules/ai-gateway/upstream-keys.js');
const { db, findResourceById, insertResource, setSetting } = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');
const { HttpError } = await import('../src/errors.js');
const {
  getIcpNumber,
  getPoliceNumber,
  readAiThinkingMode,
  readAiThinkingMinMaxTokens,
  readStoredAiThinkingMode,
  readStoredAiThinkingMinMaxTokens,
  updateSettings,
} = await import('../src/settings.js');

const originalFetch = globalThis.fetch;
test.after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* Windows 下偶发文件锁，保留临时目录即可 */
  }
});
test.beforeEach(() => {
  resetAiGatewayState();
  // 1a：密钥冷却持久化在 ai_upstream_keys；测试间重置，避免跨用例串扰。
  db.exec(
    "UPDATE ai_upstream_keys SET cooldown_until = NULL, failure_count = 0, last_error_code = ''",
  );
  globalThis.fetch = originalFetch;
});

let counter = 0;

function addAiResource({
  protocol = 'anthropic',
  key = 'test-key',
  enabled = true,
  baseUrl = 'https://1.1.1.1',
  allowPrivate = false,
  thinkingPolicy = 'auto',
  endpoints,
  model,
  budget,
} = {}) {
  counter += 1;
  const upstreamModel = model || `model-${counter}`;
  return insertResource({
    slug: `ai-${counter}`,
    name: `AI ${counter}`,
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
      ...(endpoints ? { endpoints } : {}),
      baseUrl,
      model: upstreamModel,
      // 常规模式客户端 model 必须精确命中 mappings；测试资源统一暴露公共别名，
      // 让多目标权重/故障转移用例仍可按同一对外名路由到不同上游模型。
      // 主备模式不再看名称，按 targets 顺序选择。
      models: [
        {
          model: upstreamModel,
          mappings: [upstreamModel, 'client-model', 'x'],
          enabled: true,
          type: 'chat',
        },
      ],
      auth: protocol === 'openai' ? 'bearer' : 'x-api-key',
      allowPrivate,
      thinkingPolicy,
      ...(budget ? { budget } : {}),
    },
  });
}

function addAiAggregate(modelIds, config = {}) {
  const normalized = normalizeAggregateInput({
    name: 'AI 网关',
    slug: `ai-gateway-${counter}`,
    kind: 'ai',
    config: {
      modelIds,
      // 默认用确定性的「首个生效」；权重测试直接构造普通 aggregate 对象，
      // 不依赖 aggregates.js 的策略归一化（由另一处改动并行维护）。
      strategy: 'first',
      failover: true,
      ...config,
    },
  });
  assert.deepEqual(normalized.errors, []);
  return insertAggregate(normalized.value);
}

let plainAggregateCounter = 0;

/** 不落库的普通聚合对象，供权重/策略单测直接传给 orderCandidates/requestWithFailover。 */
function aiAggregateConfig(modelIds, config = {}) {
  plainAggregateCounter += 1;
  return {
    id: 900000 + plainAggregateCounter,
    name: '权重聚合',
    slug: `weighted-${plainAggregateCounter}`,
    kind: 'ai',
    enabled: true,
    config: {
      modelIds,
      strategy: 'weighted',
      failover: true,
      ...config,
    },
  };
}

/** 固定种子 LCG，供分布统计测试使用（不依赖 Math.random，避免 flaky）。 */
function seededRandom(seed = 20261106) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('orderCandidates 过滤停用与未配置密钥的目标，旧策略按 §4 派生模式', () => {
  const a = addAiResource();
  const b = addAiResource();
  const disabled = addAiResource({ enabled: false });
  const noKey = addAiResource({ key: '' });
  const resources = [a, b, disabled, noKey];
  setAiGatewayRandomSource(() => 0);
  try {
    const first = orderCandidates(
      aiAggregateConfig([a.id, b.id], { strategy: 'weighted' }),
      resources,
    ).map((item) => item.id);
    const second = orderCandidates(
      aiAggregateConfig([a.id, b.id], { strategy: 'weighted' }),
      resources,
    ).map((item) => item.id);
    assert.deepEqual(first, [a.id, b.id]);
    assert.deepEqual(second, [a.id, b.id], '同一随机源下可复现，且不存在跨请求游标');
    assert.ok(!first.includes(disabled.id));
    assert.ok(!first.includes(noKey.id));

    // first → primary_backup（按 modelIds 顺序，priority 递减）；权重不参与。
    for (const strategy of ['first', undefined]) {
      const ordered = orderCandidates(aiAggregateConfig([a.id, b.id], { strategy }), resources).map(
        (item) => item.id,
      );
      assert.deepEqual(ordered, [a.id, b.id], `策略 ${strategy} 应按目标顺序`);
    }

    assert.throws(
      () => orderCandidates(aiAggregateConfig([]), [disabled]),
      (err) => err instanceof HttpError && err.status === 404 && /未配置对话模型/.test(err.message),
    );
    assert.throws(
      () => orderCandidates(aiAggregateConfig([disabled.id, noKey.id]), [disabled, noKey]),
      (err) => err instanceof HttpError && err.status === 503 && /当前均不可用/.test(err.message),
    );
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('weighted 按权重不放回抽样：70/30 边界、单模型 100% 与越界随机值', () => {
  const a = addAiResource();
  const b = addAiResource();
  const aggregate = aiAggregateConfig([a.id, b.id], {
    modelWeights: { [a.id]: 70, [b.id]: 30 },
  });
  const resources = [a, b];
  const firstId = (random) => {
    setAiGatewayRandomSource(() => random);
    return orderCandidates(aggregate, resources)[0].id;
  };
  try {
    assert.equal(firstId(0), a.id);
    assert.equal(firstId(0.699999), a.id, '严格小于 70% 命中第一个模型');
    assert.equal(firstId(0.7), b.id, '恰好 70% 命中第二个模型');
    assert.equal(firstId(0.999999), b.id);
    assert.equal(firstId(1), b.id, '越界随机值被夹到 [0,1)');
    assert.equal(firstId(-1), a.id, '负数随机值被夹到 0');
    assert.equal(firstId(Number.NaN), a.id, '非数值随机值安全回落到 0');

    const single = aiAggregateConfig([b.id], { modelWeights: { [b.id]: 1 } });
    for (const random of [0, 0.5, 0.999]) {
      setAiGatewayRandomSource(() => random);
      assert.deepEqual(
        orderCandidates(single, [b]).map((item) => item.id),
        [b.id],
      );
    }
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('weighted 等权 3 模型可复现且不放回、不重复', () => {
  const a = addAiResource();
  const b = addAiResource();
  const c = addAiResource();
  const aggregate = aiAggregateConfig([a.id, b.id, c.id]);
  const resources = [a, b, c];
  const draws = [0.9, 0.9, 0.9];
  const run = () => {
    let index = 0;
    setAiGatewayRandomSource(() => draws[Math.min(index++, draws.length - 1)]);
    return orderCandidates(aggregate, resources).map((item) => item.id);
  };
  try {
    const first = run();
    const second = run();
    assert.deepEqual(first, second, '相同随机序列必须得到相同顺序');
    assert.equal(first.length, 3);
    assert.equal(new Set(first).size, 3, '同一请求内不重复模型');
    assert.deepEqual(new Set(first), new Set([a.id, b.id, c.id]));

    // 旧调用方仍可传 advance；权重抽样没有游标可推进。
    setAiGatewayRandomSource(() => 0);
    assert.deepEqual(
      orderCandidates(aggregate, resources, Date.now(), { advance: false }).map((item) => item.id),
      orderCandidates(aggregate, resources, Date.now(), { advance: true }).map((item) => item.id),
    );
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('weighted 统计：70/20/10 的首个候选占比在容差内（固定种子）', async () => {
  const a = addAiResource();
  const b = addAiResource();
  const c = addAiResource();
  const aggregate = aiAggregateConfig([a.id, b.id, c.id], {
    failover: true,
    modelWeights: { [a.id]: 70, [b.id]: 20, [c.id]: 10 },
  });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body).model);
    return jsonResponse({ type: 'message', content: [] });
  };
  setAiGatewayRandomSource(seededRandom(70));
  try {
    for (let index = 0; index < 2000; index += 1) {
      const { resource } = await requestWithFailover(aggregate, {
        body: {
          model: 'client-model',
          max_tokens: 16,
          messages: [{ role: 'user', content: 'hi' }],
        },
        stream: false,
      });
      assert.equal(resource.ai.model, calls[calls.length - 1]);
    }
  } finally {
    setAiGatewayRandomSource(null);
  }
  assert.equal(calls.length, 2000, '首个候选成功时每次请求只调用一次上游');
  const ratio = (model) => calls.filter((item) => item === model).length / calls.length;
  assert.ok(Math.abs(ratio(a.ai.model) - 0.7) <= 0.05, `70% 实际 ${ratio(a.ai.model)}`);
  assert.ok(Math.abs(ratio(b.ai.model) - 0.2) <= 0.05, `20% 实际 ${ratio(b.ai.model)}`);
  assert.ok(Math.abs(ratio(c.ai.model) - 0.1) <= 0.05, `10% 实际 ${ratio(c.ai.model)}`);
});

test('weighted 统计：等权 3 模型各约 1/3（固定种子）', async () => {
  const a = addAiResource();
  const b = addAiResource();
  const c = addAiResource();
  const aggregate = aiAggregateConfig([a.id, b.id, c.id]);
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body).model);
    return jsonResponse({ type: 'message', content: [] });
  };
  setAiGatewayRandomSource(seededRandom(333));
  try {
    for (let index = 0; index < 1000; index += 1) {
      await requestWithFailover(aggregate, {
        body: {
          model: 'client-model',
          max_tokens: 16,
          messages: [{ role: 'user', content: 'hi' }],
        },
        stream: false,
      });
    }
  } finally {
    setAiGatewayRandomSource(null);
  }
  const ratio = (model) => calls.filter((item) => item === model).length / calls.length;
  for (const resource of [a, b, c]) {
    assert.ok(
      Math.abs(ratio(resource.ai.model) - 1 / 3) <= 0.05,
      `实际 ${ratio(resource.ai.model)}`,
    );
  }
});

test('weighted 故障转移：首个 500 后按抽样顺序尝试下一个且不重复', async () => {
  const a = addAiResource();
  const b = addAiResource();
  const c = addAiResource();
  const aggregate = aiAggregateConfig([a.id, b.id, c.id]);
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body).model);
    if (calls.length === 1) return jsonResponse({ error: { message: 'boom' } }, 500);
    return jsonResponse({ type: 'message', content: [] });
  };
  setAiGatewayRandomSource(() => 0); // 抽样顺序 = 列表顺序 a, b, c
  try {
    const { resource } = await requestWithFailover(aggregate, {
      body: { model: 'client-model', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
      stream: false,
    });
    assert.equal(resource.id, b.id);
  } finally {
    setAiGatewayRandomSource(null);
  }
  assert.deepEqual(calls, [a.ai.model, b.ai.model], '同一请求内不重复尝试已失败模型');
});

async function runWeightedFailoverAbortCase(a, b) {
  resetAiGatewayState();
  const aborted = aiAggregateConfig([a.id, b.id]);
  let abortedCalls = 0;
  globalThis.fetch = async () => {
    abortedCalls += 1;
    return jsonResponse({ type: 'message', content: [] });
  };
  setAiGatewayRandomSource(() => 0);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () =>
      requestWithFailover(aborted, {
        body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
        stream: false,
        signal: controller.signal,
      }),
    (err) => err instanceof HttpError && err.status === 499,
  );
  assert.equal(abortedCalls, 0);
}

test('weighted 故障转移：400/422 立即停止；旧 failover=false 已忽略仍会切换', async () => {
  const a = addAiResource();
  const b = addAiResource();
  try {
    for (const status of [400, 422]) {
      resetAiGatewayState();
      const aggregate = aiAggregateConfig([a.id, b.id]);
      let calls = 0;
      globalThis.fetch = async () => {
        calls += 1;
        return jsonResponse({ error: { message: 'invalid field' } }, status);
      };
      setAiGatewayRandomSource(() => 0);
      await assert.rejects(
        () =>
          requestWithFailover(aggregate, {
            body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
            stream: false,
          }),
        (err) => err instanceof AiUpstreamError && err.status === 400 && err.retryable === false,
      );
      assert.equal(calls, 1, `HTTP ${status} 不应继续尝试下一个目标`);
    }

    resetAiGatewayState();
    const closed = aiAggregateConfig([a.id, b.id], { failover: false });
    let closedCalls = 0;
    globalThis.fetch = async () => {
      closedCalls += 1;
      return jsonResponse({ error: { message: 'boom' } }, 500);
    };
    setAiGatewayRandomSource(() => 0);
    await assert.rejects(
      () =>
        requestWithFailover(closed, {
          body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
          stream: false,
        }),
      (err) => err instanceof AiUpstreamError && err.status === 502,
    );
    // 2.6.0 不兼容变更 #14：failover=false 被忽略，两种模式都内含故障转移。
    assert.equal(closedCalls, 2, 'failover=false 不再限制切换');
    await runWeightedFailoverAbortCase(a, b);
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('weighted 冷却：冷却目标严格排除，池内按权重重新归一化', async () => {
  const a = addAiResource();
  const b = addAiResource();
  const c = addAiResource();
  const weighted = aiAggregateConfig([a.id, b.id, c.id], {
    modelWeights: { [a.id]: 70, [b.id]: 20, [c.id]: 10 },
  });
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return jsonResponse({ error: { message: 'boom' } }, 500);
    return jsonResponse({ type: 'message', content: [] });
  };
  setAiGatewayRandomSource(() => 0);
  try {
    // 第一次请求：A 失败进入冷却，按抽样顺序切到 B。
    const { resource } = await requestWithFailover(weighted, {
      body: { model: 'x', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
      stream: false,
    });
    assert.equal(resource.id, b.id);
    const now = Date.now();

    // A 冷却后不再进入候选池；剩余 [B(20), C(10)] 重新归一化。
    setAiGatewayRandomSource(() => 0.65);
    assert.deepEqual(
      orderCandidates(weighted, [a, b, c], now).map((item) => item.id),
      [b.id, c.id],
      '冷却目标被严格排除',
    );
    setAiGatewayRandomSource(() => 0.67);
    assert.deepEqual(
      orderCandidates(weighted, [a, b, c], now).map((item) => item.id),
      [c.id, b.id],
      '池内按剩余权重重新归一化',
    );
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('weighted 全部冷却时直接 503，不再降级尝试冷却目标', async () => {
  const a = addAiResource();
  const b = addAiResource();
  const c = addAiResource();
  const aggregate = aiAggregateConfig([a.id, b.id, c.id]);
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body).model);
    return jsonResponse({ error: { message: 'boom' } }, 500);
  };
  setAiGatewayRandomSource(() => 0);
  try {
    await assert.rejects(
      () =>
        requestWithFailover(aggregate, {
          body: { model: 'x', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
          stream: false,
        }),
      (err) => err instanceof AiUpstreamError && err.status === 502,
    );
    assert.equal(calls.length, 3, '故障转移耗尽全部候选');
    await assert.rejects(
      () =>
        requestWithFailover(aggregate, {
          body: { model: 'x', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
          stream: false,
        }),
      (err) =>
        err instanceof HttpError && err.status === 503 && /当前没有可用上游/.test(err.message),
    );
    assert.equal(calls.length, 3, '全部冷却时 0 次上游请求');
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('停用/缺密钥模型不参与抽样，其权重不影响其余模型相对比例', () => {
  const a = addAiResource();
  const disabled = addAiResource({ enabled: false });
  const noKey = addAiResource({ key: '' });
  const d = addAiResource();
  const aggregate = aiAggregateConfig([a.id, disabled.id, noKey.id, d.id], {
    modelWeights: { [a.id]: 100, [disabled.id]: 1, [noKey.id]: 1, [d.id]: 10 },
  });
  const resources = [a, disabled, noKey, d];
  try {
    // 仅 A(100) 与 D(10) 进入候选池，阈值 100/110 ≈ 0.9091。
    // 若停用/缺密钥的权重被计入（总和 112），0.9 会错误命中 D。
    setAiGatewayRandomSource(() => 0.9);
    assert.deepEqual(
      orderCandidates(aggregate, resources).map((item) => item.id),
      [a.id, d.id],
    );
    setAiGatewayRandomSource(() => 0.91);
    assert.deepEqual(
      orderCandidates(aggregate, resources).map((item) => item.id),
      [d.id, a.id],
    );
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('listAiAggregateModels 从旧权重派生目标权重（clamp 1–100，缺省 10）', () => {
  const a = addAiResource();
  const b = addAiResource();
  const c = addAiResource();
  const disabled = addAiResource({ enabled: false });
  const aggregate = aiAggregateConfig([a.id, b.id, c.id, disabled.id], {
    modelWeights: {
      [a.id]: '50',
      [b.id]: 101,
      [c.id]: 1.5,
      [disabled.id]: 7,
    },
  });
  const byId = new Map(listAiAggregateModels(aggregate).map((item) => [item.id, item]));
  assert.equal(byId.get(a.id).weight, 50, '数字字符串按整数生效');
  assert.equal(byId.get(b.id).weight, 100, '越界值 clamp 到 100');
  assert.equal(byId.get(c.id).weight, 2, '小数四舍五入后 clamp');
  assert.equal(byId.get(disabled.id).weight, 7, '停用目标仍展示权重');
  assert.equal(listAiAggregateModels(aiAggregateConfig([a.id]))[0].weight, 10);
});

test('目标按入站协议过滤：不兼容目标跳过，全部不兼容返回 400', async () => {
  const anthropic = addAiResource();
  const responsesModel = addAiResource({
    protocol: 'openai',
    endpoints: [{ type: 'openai-response', path: '/v1/responses', method: 'POST' }],
  });
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonResponse({ object: 'response' });
  };
  try {
    const aggregate = aiAggregateConfig([anthropic.id, responsesModel.id], { failover: true });
    setAiGatewayRandomSource(() => 0); // 抽样顺序 [anthropic, responsesModel]
    const { resource } = await requestWithFailover(aggregate, {
      inbound: 'responses',
      stream: false,
      body: { model: 'x', input: 'hi' },
    });
    assert.equal(resource.id, responsesModel.id);
    assert.equal(calls.length, 1);
    assert.match(calls[0], /\/v1\/responses$/);

    // failover=false 已被忽略，仍会跳过不兼容目标切到可用目标。
    resetAiGatewayState();
    const closed = aiAggregateConfig([anthropic.id, responsesModel.id], { failover: false });
    setAiGatewayRandomSource(() => 0);
    const second = await requestWithFailover(closed, {
      inbound: 'responses',
      stream: false,
      body: { model: 'x', input: 'hi' },
    });
    assert.equal(second.resource.id, responsesModel.id);
    assert.equal(calls.length, 2);

    // 只有 Anthropic 目标时 Responses 入站全部端点不兼容 → 400。
    const anthropicOnly = aiAggregateConfig([anthropic.id]);
    await assert.rejects(
      () =>
        requestWithFailover(anthropicOnly, {
          inbound: 'responses',
          stream: false,
          body: { model: 'x', input: 'hi' },
        }),
      (err) =>
        err instanceof HttpError &&
        err.status === 400 &&
        /未配置 OpenAI Responses 端点/.test(err.message),
    );
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('primary_backup 纯 targets 顺序：priority 不参与排序', async () => {
  const first = addAiResource();
  const second = addAiResource();
  const disabled = addAiResource({ enabled: false });
  const noKey = addAiResource({ key: '' });
  const targetFor = (resource, priority) => ({
    resourceId: resource.id,
    model: resource.ai.model,
    type: 'chat',
    priority,
    weight: 10,
  });
  const aggregate = {
    id: 990001,
    name: '主备顺序聚合',
    slug: 'primary-order',
    kind: 'ai',
    enabled: true,
    config: {
      mode: 'primary_backup',
      targets: [
        targetFor(first, 10),
        targetFor(second, 100),
        targetFor(disabled, 99),
        targetFor(noKey, 98),
      ],
    },
  };
  assert.deepEqual(
    orderCandidates(aggregate, [noKey, disabled, second, first]).map((item) => item.id),
    [first.id, second.id],
    '候选顺序只由 targets[] 决定；停用/无密钥目标被过滤',
  );

  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (calls.length === 1) return jsonResponse({ error: { message: 'boom' } }, 500);
    return jsonResponse({ type: 'message', content: [] });
  };
  const { resource } = await requestWithFailover(aggregate, {
    body: { model: 'x', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] },
    stream: false,
  });
  assert.equal(resource.id, second.id, 'priority 100 的第二目标在 priority 10 的第一目标失败后才尝试');
  assert.equal(calls.length, 2);
});

test('旧 failover=false 被忽略：主备模式仍会按顺序切换', async () => {
  const first = addAiResource({ key: 'key-first' });
  const second = addAiResource({ key: 'key-second' });
  const aggregate = addAiAggregate([first.id, second.id], {
    strategy: 'first',
    failover: false,
  });

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({ error: { message: 'boom' } }, 500);
  };

  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
        stream: false,
      }),
    (err) =>
      err instanceof AiUpstreamError &&
      err.status === 502 &&
      /所有 AI 模型上游均失败/.test(err.message),
  );
  assert.equal(calls, 2, '两种模式都内含故障转移');
});

test('first 策略开启故障转移时按勾选顺序切换到下一个模型', async () => {
  const first = addAiResource({ key: 'key-first' });
  const second = addAiResource({ key: 'key-second' });
  const third = addAiResource({ key: 'key-third' });
  const aggregate = addAiAggregate([first.id, second.id, third.id], {
    strategy: 'first',
    failover: true,
  });

  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    if (calls.length <= 2) {
      return jsonResponse({ error: { message: 'boom' } }, 500);
    }
    return jsonResponse({
      id: 'chatcmpl-third',
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
  };

  const { resource } = await requestWithFailover(aggregate, {
    body: { model: 'x', max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] },
    stream: false,
  });
  assert.equal(resource.id, third.id);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].body.model, first.ai.model);
  assert.equal(calls[1].body.model, second.ai.model);
  assert.equal(calls[2].body.model, third.ai.model);
});

test('主备模式冷却目标严格排除，权重不参与排序', async () => {
  const a = addAiResource();
  const b = addAiResource();
  const c = addAiResource();
  // 权重故意设为 b 最高，验证 primary_backup 不按权重改变顺序。
  const aggregate = aiAggregateConfig([a.id, b.id, c.id], {
    strategy: 'first',
    modelWeights: { [a.id]: 1, [b.id]: 100, [c.id]: 1 },
  });
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    if (calls === 1) return jsonResponse({ error: { message: 'boom' } }, 500);
    return jsonResponse({ type: 'message', content: [] });
  };

  const firstOut = await requestWithFailover(aggregate, {
    body: { model: 'x', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
    stream: false,
  });
  assert.equal(firstOut.resource.id, b.id, '从列表第 1 个 A 开始，失败后按顺序切到 B');
  assert.equal(calls, 2);
  const now = Date.now();

  // A 已进入冷却：严格排除，不再作为起点；资源传入顺序也不影响 targets 顺序。
  assert.deepEqual(
    orderCandidates(aggregate, [c, b, a], now).map((item) => item.id),
    [b.id, c.id],
  );

  // 旧 failover=false 已忽略：当前只有 B/C 健康，仍会正常选中 B。
  const closed = aiAggregateConfig([a.id, b.id, c.id], { strategy: 'first', failover: false });
  const next = await requestWithFailover(closed, {
    body: { model: 'x', max_tokens: 16, messages: [{ role: 'user', content: 'hi' }] },
    stream: false,
  });
  assert.equal(next.resource.id, b.id);
  assert.equal(calls, 3);
});

test('requestWithFailover 将 OpenAI 入站请求转换为上游协议', async () => {
  const anthropic = addAiResource();
  const anthropicAggregate = addAiAggregate([anthropic.id], {
    strategy: 'first',
    failover: false,
  });
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), body: JSON.parse(init.body) };
    return jsonResponse({ type: 'message', content: [] });
  };

  await requestWithFailover(anthropicAggregate, {
    inbound: 'openai',
    stream: false,
    body: {
      model: 'client-model',
      max_tokens: 32,
      messages: [
        { role: 'system', content: '你是助手' },
        { role: 'user', content: '你好' },
      ],
    },
  });
  assert.match(captured.url, /\/v1\/messages$/);
  assert.equal(captured.body.model, anthropic.ai.model);
  assert.equal(captured.body.system, '你是助手');
  assert.equal(captured.body.max_tokens, 32);
  assert.deepEqual(captured.body.messages, [
    { role: 'user', content: [{ type: 'text', text: '你好' }] },
  ]);

  const openai = addAiResource({ protocol: 'openai' });
  const openaiAggregate = addAiAggregate([openai.id], {
    strategy: 'first',
    failover: false,
  });
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), body: JSON.parse(init.body) };
    return jsonResponse({ choices: [] });
  };
  await requestWithFailover(openaiAggregate, {
    inbound: 'openai',
    stream: false,
    body: {
      model: 'client-model',
      max_tokens: 32,
      messages: [{ role: 'user', content: '你好' }],
    },
  });
  assert.match(captured.url, /\/v1\/chat\/completions$/);
  assert.equal(captured.body.model, openai.ai.model);
  assert.deepEqual(captured.body.messages, [{ role: 'user', content: '你好' }]);
});

test('requestWithFailover 在上游失败时切换到下一个模型', async () => {
  const first = addAiResource({ key: 'key-first' });
  const second = addAiResource({ key: 'key-second', protocol: 'openai' });
  const aggregate = addAiAggregate([first.id, second.id]);

  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    if (calls.length === 1) {
      return jsonResponse({ error: { message: 'boom' } }, 500);
    }
    return jsonResponse({
      id: 'chatcmpl-1',
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
  };

  const { response, resource } = await requestWithFailover(aggregate, {
    body: {
      model: 'client-model',
      max_tokens: 32,
      messages: [{ role: 'user', content: 'hi' }],
    },
    stream: false,
  });
  assert.equal(response.status, 200);
  assert.equal(resource.id, second.id);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers['x-api-key'], 'key-first');
  assert.equal(calls[1].headers.authorization, 'Bearer key-second');
  assert.equal(calls[1].body.model, second.ai.model);
});

test('failover=false 时只尝试第一个模型并返回清理后的错误', async () => {
  const only = addAiResource({ key: 'sk-secret-key-123456' });
  const aggregate = addAiAggregate([only.id], { failover: false });

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({ error: { message: 'invalid key sk-secret-key-123456' } }, 401);
  };

  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
        stream: false,
      }),
    (err) => {
      assert.ok(err instanceof AiUpstreamError);
      assert.equal(err.status, 502);
      assert.match(err.message, /认证或接口地址配置有误/);
      assert.doesNotMatch(err.message, /sk-secret-key-123456/);
      return true;
    },
  );
  assert.equal(calls, 1);
});

test('requestWithFailover 在全部失败时保留最后一个错误状态', async () => {
  const first = addAiResource({ key: 'key-a' });
  const second = addAiResource({ key: 'key-b' });
  const aggregate = addAiAggregate([first.id, second.id]);
  globalThis.fetch = async () => jsonResponse({ error: 'rate limited' }, 429);
  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
        stream: false,
      }),
    (err) => err instanceof AiUpstreamError && err.status === 429,
  );
});

test('上游 400/422 返回 400、不泄漏详情并停止故障转移', async () => {
  for (const status of [400, 422]) {
    resetAiGatewayState();
    const first = addAiResource({ key: 'key-first' });
    const second = addAiResource({ key: 'key-second' });
    const aggregate = addAiAggregate([first.id, second.id]);
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return jsonResponse({ error: { message: 'invalid field sk-secret-key-123456' } }, status);
    };

    await assert.rejects(
      () =>
        requestWithFailover(aggregate, {
          body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
          stream: false,
        }),
      (err) => {
        assert.ok(err instanceof AiUpstreamError);
        assert.equal(err.status, 400);
        assert.equal(err.retryable, false);
        assert.match(err.message, /上游拒绝了请求参数/);
        assert.doesNotMatch(err.message, /invalid field|sk-secret/);
        assert.match(err.detail, /invalid field/);
        assert.doesNotMatch(err.detail, /sk-secret/);
        return true;
      },
    );
    assert.equal(calls, 1);
  }
});

test('上游 401 映射为 502、不泄漏详情并允许切换模型', async () => {
  const first = addAiResource({ key: 'key-first' });
  const second = addAiResource({ key: 'key-second' });
  const aggregate = addAiAggregate([first.id, second.id]);
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    if (calls.length === 1) {
      return jsonResponse({ error: { message: 'invalid key key-first' } }, 401);
    }
    return jsonResponse({
      id: 'chatcmpl-2',
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 1, completion_tokens: 1 },
    });
  };

  const { resource } = await requestWithFailover(aggregate, {
    body: { model: 'x', max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] },
    stream: false,
  });
  assert.equal(resource.id, second.id);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].body.thinking.type, 'disabled');
});

test('上游 408/504 统一映射为 504', async () => {
  for (const status of [408, 504]) {
    resetAiGatewayState();
    const resource = addAiResource();
    const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
    globalThis.fetch = async () => jsonResponse({ error: 'timeout' }, status);
    await assert.rejects(
      () =>
        requestWithFailover(aggregate, {
          body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
          stream: false,
        }),
      (err) => err instanceof AiUpstreamError && err.status === 504 && /请求超时/.test(err.message),
    );
  }
});

test('validateAnthropicMessagesBody 校验最小 Anthropic 请求结构', () => {
  const base = {
    model: 'claude-test',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hi' }],
  };
  assert.equal(validateAnthropicMessagesBody(base), null);
  assert.match(validateAnthropicMessagesBody(null), /JSON 对象/);
  assert.match(validateAnthropicMessagesBody({ ...base, messages: [] }), /非空/);
  assert.match(validateAnthropicMessagesBody({ ...base, model: '  ' }), /model/);
  assert.equal(
    validateAnthropicMessagesBody({
      ...base,
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'system', content: 'mid-conversation instruction' },
        { role: 'assistant', content: 'ok' },
      ],
    }),
    null,
  );
  assert.match(
    validateAnthropicMessagesBody({
      ...base,
      messages: [{ role: 'tool', content: 'x' }],
    }),
    /role/,
  );
  // system 只能在顶层或对话中段，作为首条消息必须拒绝，避免上游错误渲染。
  assert.match(
    validateAnthropicMessagesBody({
      ...base,
      messages: [{ role: 'system', content: '系统提示' }],
    }),
    /首条消息不能是 system/,
  );
  assert.match(validateAnthropicMessagesBody({ ...base, messages: [{ role: 'user' }] }), /content/);
  for (const maxTokens of [undefined, 0, -1, 1.5, 200001, '100']) {
    assert.match(validateAnthropicMessagesBody({ ...base, max_tokens: maxTokens }), /max_tokens/);
  }
  assert.equal(validateAnthropicMessagesBody({ ...base, max_tokens: 200000 }), null);
  // count_tokens 不要求 max_tokens。
  assert.equal(
    validateAnthropicMessagesBody(
      { model: 'claude-test', messages: base.messages },
      { requireMaxTokens: false },
    ),
    null,
  );
});

function assertThinkingPassthroughVariants(base) {
  // Claude 4.6+ 使用 adaptive，Sonnet 5.5 使用 between_tools；网关原样透传。
  for (const thinking of [
    { type: 'adaptive' },
    { type: 'adaptive', display: 'summarized' },
    { type: 'between_tools' },
  ]) {
    assert.equal(validateAnthropicMessagesBody({ ...base, thinking }), null);
  }
  // adaptive 不受旧式 budget_tokens 与强制工具选择的组合限制，交给上游判断。
  assert.equal(
    validateAnthropicMessagesBody({
      ...base,
      thinking: { type: 'adaptive' },
      tool_choice: { type: 'any' },
    }),
    null,
  );
  for (const toolChoice of [{ type: 'any' }, { type: 'tool', name: 'lookup' }]) {
    assert.match(
      validateAnthropicMessagesBody({
        ...base,
        thinking: { type: 'enabled', budget_tokens: 512 },
        tool_choice: toolChoice,
      }),
      /tool_choice/,
    );
  }
  assert.equal(
    validateAnthropicMessagesBody({
      ...base,
      thinking: { type: 'enabled', budget_tokens: 512 },
      tool_choice: { type: 'auto' },
    }),
    null,
  );
  // count_tokens 不生成内容，不需要拦截 thinking 与强制工具选择的组合。
  assert.equal(
    validateAnthropicMessagesBody(
      {
        model: 'claude-test',
        messages: base.messages,
        thinking: { type: 'enabled', budget_tokens: 512 },
        tool_choice: { type: 'any' },
      },
      { requireMaxTokens: false },
    ),
    null,
  );
}

test('validateAnthropicMessagesBody 校验 thinking 与 tool_choice 冲突', () => {
  const base = {
    model: 'claude-test',
    max_tokens: 1024,
    messages: [{ role: 'user', content: 'hi' }],
  };
  assert.match(
    validateAnthropicMessagesBody({ ...base, thinking: 'enabled' }),
    /thinking 必须是对象/,
  );
  assert.match(
    validateAnthropicMessagesBody({ ...base, thinking: { type: 'auto' } }),
    /thinking\.type/,
  );
  assert.match(
    validateAnthropicMessagesBody({ ...base, thinking: { type: 'enabled' } }),
    /budget_tokens/,
  );
  assert.match(
    validateAnthropicMessagesBody({
      ...base,
      thinking: { type: 'enabled', budget_tokens: 0 },
    }),
    /budget_tokens/,
  );
  assert.match(
    validateAnthropicMessagesBody({
      ...base,
      thinking: { type: 'enabled', budget_tokens: 1024 },
    }),
    /小于 max_tokens/,
  );
  assert.equal(
    validateAnthropicMessagesBody({
      ...base,
      thinking: { type: 'enabled', budget_tokens: 512 },
    }),
    null,
  );
  assert.equal(validateAnthropicMessagesBody({ ...base, thinking: { type: 'disabled' } }), null);
  assertThinkingPassthroughVariants(base);
});

test('handleMessagesRequest 在入口拦截无效参数与 thinking/tool_choice 冲突', async () => {
  const resource = addAiResource();
  const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({ type: 'message', content: [] });
  };

  const missingMax = mockResponse();
  await handleMessagesRequest({
    res: missingMax,
    aggregate,
    body: { model: 'm', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(missingMax.statusCode, 400);
  assert.match(JSON.parse(missingMax.body).error.message, /max_tokens/);

  const conflict = mockResponse();
  await handleMessagesRequest({
    res: conflict,
    aggregate,
    body: {
      model: 'm',
      max_tokens: 1024,
      messages: [{ role: 'user', content: 'hi' }],
      thinking: { type: 'enabled', budget_tokens: 512 },
      tool_choice: { type: 'any' },
    },
  });
  assert.equal(conflict.statusCode, 400);
  assert.match(JSON.parse(conflict.body).error.message, /tool_choice/);
  assert.equal(calls, 0);
});

test('Anthropic 上游在预算过小时补 thinking.disabled，显式设置保持原样', async () => {
  const resource = addAiResource();
  const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push(JSON.parse(init.body));
    return jsonResponse({ type: 'message', content: [] });
  };
  const base = {
    model: 'client-model',
    max_tokens: 100,
    messages: [{ role: 'user', content: 'hi' }],
  };

  await requestWithFailover(aggregate, { body: base, stream: false });
  assert.deepEqual(captured[0].thinking, { type: 'disabled' });
  assert.equal(captured[0].model, resource.ai.model);

  const explicit = { type: 'enabled', budget_tokens: 50 };
  await requestWithFailover(aggregate, {
    body: { ...base, thinking: explicit },
    stream: false,
  });
  assert.deepEqual(captured[1].thinking, explicit);

  await requestWithFailover(aggregate, {
    inbound: 'openai',
    body: {
      model: 'client-model',
      max_tokens: 32,
      messages: [{ role: 'user', content: 'hi' }],
    },
    stream: false,
  });
  assert.deepEqual(captured[2].thinking, { type: 'disabled' });

  process.env.AI_THINKING_MODE = 'passthrough';
  try {
    await requestWithFailover(aggregate, { body: base, stream: false });
    assert.equal(captured[3].thinking, undefined);
  } finally {
    delete process.env.AI_THINKING_MODE;
  }

  const openai = addAiResource({ protocol: 'openai' });
  const openaiAggregate = addAiAggregate([openai.id], { strategy: 'first', failover: false });
  await requestWithFailover(openaiAggregate, {
    body: { model: 'client-model', max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] },
    stream: false,
  });
  assert.equal(captured[4].thinking, undefined);
});

async function runThinkingDefaultBudgetChecks(send, lastThinking) {
  // 默认阈值 1024：低于阈值补 disabled，达到阈值保留上游默认（不注入），
  // 这样大预算的正常对话轮能看到思考流，而小预算的后台调用不会被思考耗光。
  await send({ max_tokens: 1023 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  await send({ max_tokens: 1024 });
  assert.equal(lastThinking(), undefined);
  await send({ max_tokens: 32000 });
  assert.equal(lastThinking(), undefined);

  // 预算够大但强制工具选择时仍然注入：部分思考模型不接受 thinking 与 any/tool 并存。
  await send({ max_tokens: 4096, tool_choice: { type: 'any' } });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  await send({ max_tokens: 4096, tool_choice: { type: 'tool', name: 'lookup' } });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  await send({ max_tokens: 4096, tool_choice: { type: 'auto' } });
  assert.equal(lastThinking(), undefined);

  // 客户端显式提供 thinking 时不受阈值影响，小预算也原样透传。
  await send({ max_tokens: 64, thinking: { type: 'adaptive' } });
  assert.deepEqual(lastThinking(), { type: 'adaptive' });
}

async function runThinkingOpenAiInboundChecks(send, aggregate, captured, lastThinking) {
  // OpenAI 入站转换后补 max_tokens 4096，达到阈值不再注入。
  await requestWithFailover(aggregate, {
    inbound: 'openai',
    body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }] },
    stream: false,
  });
  assert.equal(lastThinking(), undefined);
  assert.equal(captured.at(-1).body.max_tokens, 4096);
  // OpenAI 入站的 tool_choice:"required" 会被映射成 Anthropic 的 {type:"any"}，
  // 于是即使补出来的 4096 达到阈值，仍然按「强制工具选择」注入 disabled。
  await requestWithFailover(aggregate, {
    inbound: 'openai',
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hi' }],
      tool_choice: 'required',
      tools: [
        {
          type: 'function',
          function: { name: 'lookup', parameters: { type: 'object', properties: {} } },
        },
      ],
    },
    stream: false,
  });
  assert.deepEqual(captured.at(-1).body.tool_choice, { type: 'any' });
  assert.deepEqual(lastThinking(), { type: 'disabled' });

  // 多轮 tool_use 循环：历史里带上一轮的 thinking 块（含空 signature，中转类上游的真实形状）
  // 且本轮不传顶层 thinking 时，大预算请求既不注入、也不能把回放的 thinking 块丢掉，
  // 否则 Claude Code 的 agentic loop 会被打断。
  const replayedThinking = { type: 'thinking', thinking: '先查一下天气', signature: '' };
  await send({
    max_tokens: 32000,
    tools: [
      {
        name: 'get_weather',
        description: '查询天气',
        input_schema: { type: 'object', properties: {} },
      },
    ],
    messages: [
      { role: 'user', content: '北京天气怎么样？' },
      {
        role: 'assistant',
        content: [
          replayedThinking,
          { type: 'tool_use', id: 'toolu_1', name: 'get_weather', input: { city: '北京' } },
        ],
      },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '晴，12℃' }],
      },
    ],
  });
  assert.equal(lastThinking(), undefined);
  assert.deepEqual(captured.at(-1).body.messages[1].content[0], replayedThinking);
}

async function runCountTokensInjectionChecks(aggregate, captured) {
  // count_tokens 转发前会删掉 max_tokens，拿不到预算，仍然注入。
  const messageFetch = async (url, init) => {
    captured.push({ url: String(url), body: JSON.parse(init.body) });
    return jsonResponse({ type: 'message', content: [] });
  };
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), body: JSON.parse(init.body) });
    return jsonResponse({ input_tokens: 7 });
  };
  const sendCountTokens = async () => {
    const res = mockResponse();
    await handleCountTokensRequest({
      res,
      aggregate,
      body: {
        model: 'client-model',
        max_tokens: 32000,
        messages: [{ role: 'user', content: 'hi' }],
      },
      clientHeaders: {},
    });
    assert.equal(res.statusCode, 200);
    assert.equal(captured.at(-1).body.max_tokens, undefined);
  };
  await sendCountTokens();
  assert.deepEqual(captured.at(-1).body.thinking, { type: 'disabled' });

  globalThis.fetch = messageFetch;
  return { messageFetch, sendCountTokens };
}

async function runThinkingEnvThresholdChecks(
  send,
  lastThinking,
  messageFetch,
  sendCountTokens,
  captured,
) {
  // 阈值可配置：调高后原本放行的预算重新注入；0 表示从不注入；非法值回落默认。
  process.env.AI_THINKING_MIN_MAX_TOKENS = '4096';
  try {
    await send({ max_tokens: 2048 });
    assert.deepEqual(lastThinking(), { type: 'disabled' });
    await send({ max_tokens: 4096 });
    assert.equal(lastThinking(), undefined);
  } finally {
    delete process.env.AI_THINKING_MIN_MAX_TOKENS;
  }
  // 阈值 0 = 从不注入，消息与 count_tokens 两条路径都必须遵守。
  // count_tokens 若仍注入，对拒绝 thinking.disabled 的上游每次都要白付一次 400 +
  // 重试往返，而 count_tokens 的 400 不进负缓存，Claude Code 又高频调用它。
  process.env.AI_THINKING_MIN_MAX_TOKENS = '0';
  try {
    await send({ max_tokens: 32 });
    assert.equal(lastThinking(), undefined);
    globalThis.fetch = async (url, init) => {
      captured.push({ url: String(url), body: JSON.parse(init.body) });
      return jsonResponse({ input_tokens: 7 });
    };
    await sendCountTokens();
    assert.equal(captured.at(-1).body.thinking, undefined);
  } finally {
    delete process.env.AI_THINKING_MIN_MAX_TOKENS;
    globalThis.fetch = messageFetch;
  }
}

async function runThinkingEnvInvalidChecks(send, lastThinking) {
  // 首尾空白按 trim 后接受；超出安全整数范围的值回落默认（parseInt 会得到 1e20，
  // 只有 Number.isSafeInteger 这道校验能拦住它）。
  process.env.AI_THINKING_MIN_MAX_TOKENS = '  2048  ';
  try {
    await send({ max_tokens: 1500 });
    assert.deepEqual(lastThinking(), { type: 'disabled' }, '带空白的合法阈值应生效');
    await send({ max_tokens: 2048 });
    assert.equal(lastThinking(), undefined, '带空白的合法阈值应生效');
  } finally {
    delete process.env.AI_THINKING_MIN_MAX_TOKENS;
  }
  // parseInt('99999999999999999999') 得到 1e20，若没被 Number.isSafeInteger 拦住，
  // 1e6 会小于阈值而被注入；回落到默认 1024 时 1e6 应当放行。
  process.env.AI_THINKING_MIN_MAX_TOKENS = '99999999999999999999';
  try {
    await send({ max_tokens: 512 });
    assert.deepEqual(lastThinking(), { type: 'disabled' }, '溢出阈值应回落默认 1024');
    await send({ max_tokens: 1_000_000 });
    assert.equal(lastThinking(), undefined, '溢出阈值应回落默认 1024，不能按 1e20 生效');
  } finally {
    delete process.env.AI_THINKING_MIN_MAX_TOKENS;
  }
  for (const invalid of ['abc', '-1', '12.9']) {
    process.env.AI_THINKING_MIN_MAX_TOKENS = invalid;
    try {
      await send({ max_tokens: 512 });
      assert.deepEqual(lastThinking(), { type: 'disabled' }, `非法阈值 ${invalid} 应回落默认`);
      await send({ max_tokens: 1024 });
      assert.equal(lastThinking(), undefined, `非法阈值 ${invalid} 应回落默认`);
    } finally {
      delete process.env.AI_THINKING_MIN_MAX_TOKENS;
    }
  }
}

async function runThinkingOpenAiUpstreamCheck(lastThinking) {
  // OpenAI 上游无论预算大小都不注入。
  const openai = addAiResource({ protocol: 'openai' });
  const openaiAggregate = addAiAggregate([openai.id], { strategy: 'first', failover: false });
  await requestWithFailover(openaiAggregate, {
    body: { model: 'client-model', max_tokens: 32000, messages: [{ role: 'user', content: 'hi' }] },
    stream: false,
  });
  assert.equal(lastThinking(), undefined);
}

async function runThinkingInjectionTest() {
  const resource = addAiResource();
  const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), body: JSON.parse(init.body) });
    return jsonResponse({ type: 'message', content: [] });
  };
  const send = (extra) =>
    requestWithFailover(aggregate, {
      body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }], ...extra },
      stream: false,
    });
  const lastThinking = () => captured.at(-1).body.thinking;
  await runThinkingDefaultBudgetChecks(send, lastThinking);
  await runThinkingOpenAiInboundChecks(send, aggregate, captured, lastThinking);
  const { messageFetch, sendCountTokens } = await runCountTokensInjectionChecks(
    aggregate,
    captured,
  );
  await runThinkingEnvThresholdChecks(send, lastThinking, messageFetch, sendCountTokens, captured);
  await runThinkingEnvInvalidChecks(send, lastThinking);
  await runThinkingOpenAiUpstreamCheck(lastThinking);
}

test('thinking 注入只在预算过小或强制工具选择时发生，阈值可配置', async () => {
  await runThinkingInjectionTest();
});

async function runPerResourceAlwaysChecks(send, lastThinking, alwaysAgg) {
  // always：大预算、非强制工具选择也注入（开思考后单次响应过慢的模型用它关掉思考）。
  await send(alwaysAgg, { max_tokens: 32000 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  // 策略 > env：passthrough 只对 auto 生效，压不过 per-resource always。
  process.env.AI_THINKING_MODE = 'passthrough';
  try {
    await send(alwaysAgg, { max_tokens: 32000 });
    assert.deepEqual(lastThinking(), { type: 'disabled' });
  } finally {
    delete process.env.AI_THINKING_MODE;
  }
}

async function runPerResourceNeverAutoChecks(send, lastThinking, neverAgg, autoAgg, alwaysAgg) {
  // never：小预算也不注入（拒绝 thinking.disabled 的上游用它免掉白付的 400 + 重试）。
  await send(neverAgg, { max_tokens: 32 });
  assert.equal(lastThinking(), undefined);
  // never 在 env 会触发注入的条件下同样不注入。
  process.env.AI_THINKING_MIN_MAX_TOKENS = '999999';
  try {
    await send(neverAgg, { max_tokens: 32000, tool_choice: { type: 'any' } });
    assert.equal(lastThinking(), undefined);
  } finally {
    delete process.env.AI_THINKING_MIN_MAX_TOKENS;
  }
  // auto：与既有阈值行为完全一致。
  await send(autoAgg, { max_tokens: 512 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  await send(autoAgg, { max_tokens: 4096 });
  assert.equal(lastThinking(), undefined);
  // 任何策略都不覆盖客户端的显式 thinking。
  await send(alwaysAgg, { max_tokens: 32000, thinking: { type: 'adaptive' } });
  assert.deepEqual(lastThinking(), { type: 'adaptive' });
  await send(neverAgg, { max_tokens: 32, thinking: { type: 'enabled', budget_tokens: 16 } });
  assert.deepEqual(lastThinking(), { type: 'enabled', budget_tokens: 16 });
  // OpenAI 上游即使资源配了 always 也不注入（thinking 是 Anthropic 专有字段）。
  const openaiAlways = addAiResource({ protocol: 'openai', thinkingPolicy: 'always' });
  const openaiAgg = addAiAggregate([openaiAlways.id], { strategy: 'first', failover: false });
  await send(openaiAgg, { max_tokens: 32 });
  assert.equal(lastThinking(), undefined);
}

test('per-resource thinkingPolicy：always 总是注入，never 从不注入，auto 跟随全局阈值', async () => {
  const always = addAiResource({ thinkingPolicy: 'always' });
  const alwaysAgg = addAiAggregate([always.id], { strategy: 'first', failover: false });
  const never = addAiResource({ thinkingPolicy: 'never' });
  const neverAgg = addAiAggregate([never.id], { strategy: 'first', failover: false });
  const auto = addAiResource();
  const autoAgg = addAiAggregate([auto.id], { strategy: 'first', failover: false });
  // 写读路径都不能丢掉 thinkingPolicy：insertResource 落库后 findResourceById 原样取回。
  assert.equal(findResourceById(always.id).ai.thinkingPolicy, 'always');
  assert.equal(findResourceById(never.id).ai.thinkingPolicy, 'never');
  assert.equal(findResourceById(auto.id).ai.thinkingPolicy, 'auto');

  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push(JSON.parse(init.body));
    return jsonResponse({ type: 'message', content: [] });
  };
  const send = (aggregate, extra) =>
    requestWithFailover(aggregate, {
      body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }], ...extra },
      stream: false,
    });
  const lastThinking = () => captured.at(-1).thinking;
  await runPerResourceAlwaysChecks(send, lastThinking, alwaysAgg);
  await runPerResourceNeverAutoChecks(send, lastThinking, neverAgg, autoAgg, alwaysAgg);
});

async function runGlobalOverrideAlwaysChecks(send, lastThinking, neverAgg) {
  // override=always 压过 per-resource never。
  setSetting('ai_thinking_override', 'always');
  await send(neverAgg, { max_tokens: 32000 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  // override=always 也压过 env passthrough 与阈值 0（保底开关是最高优先级）。
  process.env.AI_THINKING_MODE = 'passthrough';
  await send(neverAgg, { max_tokens: 32000 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  delete process.env.AI_THINKING_MODE;
  process.env.AI_THINKING_MIN_MAX_TOKENS = '0';
  await send(neverAgg, { max_tokens: 32 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  delete process.env.AI_THINKING_MIN_MAX_TOKENS;
  // 但不覆盖客户端的显式 thinking。
  await send(neverAgg, { max_tokens: 32000, thinking: { type: 'adaptive' } });
  assert.deepEqual(lastThinking(), { type: 'adaptive' });
}

async function runGlobalOverrideRemainingChecks(send, lastThinking, neverAgg, alwaysAgg, autoAgg) {
  // 直接改写 settings 表后下一个请求立即生效（没有缓存），压过 per-resource always。
  setSetting('ai_thinking_override', 'never');
  await send(alwaysAgg, { max_tokens: 32 });
  assert.equal(lastThinking(), undefined);

  // 翻回 none 恢复 per-resource 策略。
  setSetting('ai_thinking_override', 'none');
  await send(alwaysAgg, { max_tokens: 32000 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  await send(neverAgg, { max_tokens: 32 });
  assert.equal(lastThinking(), undefined);

  // 库里的非法值回落 none（不覆盖），auto 资源继续按阈值判定。
  setSetting('ai_thinking_override', 'sometimes');
  await send(autoAgg, { max_tokens: 32 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  await send(autoAgg, { max_tokens: 4096 });
  assert.equal(lastThinking(), undefined);
}

test('全局 ai_thinking_override 压过 per-resource 策略与 env，运行时翻动立即生效', async () => {
  const never = addAiResource({ thinkingPolicy: 'never' });
  const neverAgg = addAiAggregate([never.id], { strategy: 'first', failover: false });
  const always = addAiResource({ thinkingPolicy: 'always' });
  const alwaysAgg = addAiAggregate([always.id], { strategy: 'first', failover: false });
  const auto = addAiResource();
  const autoAgg = addAiAggregate([auto.id], { strategy: 'first', failover: false });
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push(JSON.parse(init.body));
    return jsonResponse({ type: 'message', content: [] });
  };
  const send = (aggregate, extra) =>
    requestWithFailover(aggregate, {
      body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }], ...extra },
      stream: false,
    });
  const lastThinking = () => captured.at(-1).thinking;
  try {
    await runGlobalOverrideAlwaysChecks(send, lastThinking, neverAgg);
    await runGlobalOverrideRemainingChecks(send, lastThinking, neverAgg, alwaysAgg, autoAgg);
  } finally {
    setSetting('ai_thinking_override', 'none');
    delete process.env.AI_THINKING_MODE;
    delete process.env.AI_THINKING_MIN_MAX_TOKENS;
  }
});

test('count_tokens 路径同样遵守全局 override 与 per-resource never', async () => {
  const never = addAiResource({ thinkingPolicy: 'never' });
  const neverAgg = addAiAggregate([never.id], { strategy: 'first', failover: false });
  const always = addAiResource({ thinkingPolicy: 'always' });
  const alwaysAgg = addAiAggregate([always.id], { strategy: 'first', failover: false });
  const auto = addAiResource();
  const autoAgg = addAiAggregate([auto.id], { strategy: 'first', failover: false });
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), body: JSON.parse(init.body) });
    return jsonResponse({ input_tokens: 7 });
  };
  const sendCountTokens = async (aggregate) => {
    const res = mockResponse();
    await handleCountTokensRequest({
      res,
      aggregate,
      body: {
        model: 'client-model',
        max_tokens: 32000,
        messages: [{ role: 'user', content: 'hi' }],
      },
      clientHeaders: {},
    });
    assert.equal(res.statusCode, 200);
    assert.equal(captured.at(-1).body.max_tokens, undefined);
  };

  try {
    // per-resource never：count_tokens 也不注入，对拒绝 disabled 的上游不再白付 400 + 重试。
    await sendCountTokens(neverAgg);
    assert.equal(captured.at(-1).body.thinking, undefined);
    // auto 资源维持既有行为：count_tokens 拿不到预算，仍注入。
    await sendCountTokens(autoAgg);
    assert.deepEqual(captured.at(-1).body.thinking, { type: 'disabled' });
    // override=never 压过 per-resource always。
    setSetting('ai_thinking_override', 'never');
    await sendCountTokens(alwaysAgg);
    assert.equal(captured.at(-1).body.thinking, undefined);
    // override=always 对 count_tokens 同样生效，压过 per-resource never。
    setSetting('ai_thinking_override', 'always');
    await sendCountTokens(neverAgg);
    assert.deepEqual(captured.at(-1).body.thinking, { type: 'disabled' });
  } finally {
    setSetting('ai_thinking_override', 'none');
  }
});

async function runSettingsModeChecks(send, lastThinking) {
  // DB passthrough 压过默认 off：小预算也不注入（生产够不着 env 时的设置页开关）。
  setSetting('ai_thinking_mode', 'passthrough');
  await send({ max_tokens: 32 });
  assert.equal(lastThinking(), undefined);
  // DB off 压过 env passthrough：小预算注入。
  setSetting('ai_thinking_mode', 'off');
  process.env.AI_THINKING_MODE = 'passthrough';
  await send({ max_tokens: 32 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  // DB 清空后回落 env passthrough：小预算不注入。
  setSetting('ai_thinking_mode', '');
  await send({ max_tokens: 32 });
  assert.equal(lastThinking(), undefined);
  // DB 非法模式按未设置处理：仍回落 env passthrough。
  setSetting('ai_thinking_mode', 'turbo');
  await send({ max_tokens: 32 });
  assert.equal(lastThinking(), undefined);
  // env 也没有 → 默认 off：小预算注入。
  delete process.env.AI_THINKING_MODE;
  await send({ max_tokens: 32 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  setSetting('ai_thinking_mode', '');
}

async function runSettingsThresholdChecks(send, lastThinking) {
  // DB 阈值 999999 压过默认 1024：大预算也注入。
  setSetting('ai_thinking_min_max_tokens', '999999');
  await send({ max_tokens: 32000 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  // DB 阈值压过 env 阈值：DB 1024 + env 999999 → 预算 2048 不注入。
  setSetting('ai_thinking_min_max_tokens', '1024');
  process.env.AI_THINKING_MIN_MAX_TOKENS = '999999';
  await send({ max_tokens: 2048 });
  assert.equal(lastThinking(), undefined);
  // DB 清空后回落 env 999999：预算 2048 注入。
  setSetting('ai_thinking_min_max_tokens', '');
  await send({ max_tokens: 2048 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  delete process.env.AI_THINKING_MIN_MAX_TOKENS;
}

async function runSettingsThresholdZeroChecks(send, lastThinking, autoAgg, captured, messageFetch) {
  // DB 阈值 0 = 从不注入，消息与 count_tokens 两条路径都遵守。
  setSetting('ai_thinking_min_max_tokens', '0');
  await send({ max_tokens: 32 });
  assert.equal(lastThinking(), undefined);
  globalThis.fetch = async (url, init) => {
    captured.push(JSON.parse(init.body));
    return jsonResponse({ input_tokens: 7 });
  };
  const res = mockResponse();
  await handleCountTokensRequest({
    res,
    aggregate: autoAgg,
    body: { model: 'client-model', max_tokens: 32000, messages: [{ role: 'user', content: 'hi' }] },
    clientHeaders: {},
  });
  assert.equal(res.statusCode, 200);
  assert.equal(captured.at(-1).thinking, undefined);
  setSetting('ai_thinking_min_max_tokens', '');
  globalThis.fetch = messageFetch;

  // DB 非法阈值按未设置处理：回落默认 1024（512 注入、1024 放行）。
  setSetting('ai_thinking_min_max_tokens', 'abc');
  await send({ max_tokens: 512 });
  assert.deepEqual(lastThinking(), { type: 'disabled' });
  await send({ max_tokens: 1024 });
  assert.equal(lastThinking(), undefined);
}

test('设置页 thinking 模式/阈值（DB）压过 env，未设置回落 env/默认', async () => {
  const auto = addAiResource();
  const autoAgg = addAiAggregate([auto.id], { strategy: 'first', failover: false });
  const captured = [];
  const messageFetch = async (url, init) => {
    captured.push(JSON.parse(init.body));
    return jsonResponse({ type: 'message', content: [] });
  };
  globalThis.fetch = messageFetch;
  const send = (extra) =>
    requestWithFailover(autoAgg, {
      body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }], ...extra },
      stream: false,
    });
  const lastThinking = () => captured.at(-1).thinking;
  try {
    await runSettingsModeChecks(send, lastThinking);
    await runSettingsThresholdChecks(send, lastThinking);
    await runSettingsThresholdZeroChecks(send, lastThinking, autoAgg, captured, messageFetch);
  } finally {
    setSetting('ai_thinking_mode', '');
    setSetting('ai_thinking_min_max_tokens', '');
    delete process.env.AI_THINKING_MODE;
    delete process.env.AI_THINKING_MIN_MAX_TOKENS;
    globalThis.fetch = messageFetch;
  }
});

test('updateSettings 白名单：模式/阈值非法值静默忽略，空串清除，溢出安全整数不写入', () => {
  try {
    // 合法模式写入并回显，生效值立即跟随（直读 DB 无缓存）。
    assert.equal(updateSettings({ aiThinkingMode: 'passthrough' }).aiThinkingMode, 'passthrough');
    assert.equal(readStoredAiThinkingMode(), 'passthrough');
    assert.equal(readAiThinkingMode(), 'passthrough');
    // 白名单外的值静默忽略：现有设置保持不变、不写坏 DB。
    assert.equal(updateSettings({ aiThinkingMode: 'turbo' }).aiThinkingMode, 'passthrough');
    assert.equal(readStoredAiThinkingMode(), 'passthrough');
    // 空串清除 DB 设置，生效值回落 env/默认。
    assert.equal(updateSettings({ aiThinkingMode: '' }).aiThinkingMode, '');
    assert.equal(readAiThinkingMode(), 'off');

    // 阈值：非负整数字符串写入，'0' 合法（语义 = 从不注入）。
    assert.equal(updateSettings({ aiThinkingMinMaxTokens: '4096' }).aiThinkingMinMaxTokens, '4096');
    assert.equal(readAiThinkingMinMaxTokens(), 4096);
    assert.equal(updateSettings({ aiThinkingMinMaxTokens: '0' }).aiThinkingMinMaxTokens, '0');
    assert.equal(readAiThinkingMinMaxTokens(), 0);
    // 非法值与溢出安全整数的数字串静默忽略，不写坏 DB。
    for (const invalid of ['abc', '-1', '12.9', '99999999999999999999']) {
      assert.equal(
        updateSettings({ aiThinkingMinMaxTokens: invalid }).aiThinkingMinMaxTokens,
        '0',
        `非法阈值 ${invalid} 应被忽略、保持现有设置`,
      );
      assert.equal(readStoredAiThinkingMinMaxTokens(), '0');
    }
    // 空串清除，回落 env/默认。
    assert.equal(updateSettings({ aiThinkingMinMaxTokens: '' }).aiThinkingMinMaxTokens, '');
    assert.equal(readAiThinkingMinMaxTokens(), 1024);
    // env 解析顺序：DB 清空后 env 生效（含 set-but-empty 的非法 env 回落默认）。
    process.env.AI_THINKING_MIN_MAX_TOKENS = '2048';
    assert.equal(readAiThinkingMinMaxTokens(), 2048);
    process.env.AI_THINKING_MIN_MAX_TOKENS = '';
    assert.equal(readAiThinkingMinMaxTokens(), 1024);
    delete process.env.AI_THINKING_MIN_MAX_TOKENS;
    process.env.AI_THINKING_MODE = 'passthrough';
    assert.equal(readAiThinkingMode(), 'passthrough');
  } finally {
    setSetting('ai_thinking_mode', '');
    setSetting('ai_thinking_min_max_tokens', '');
    delete process.env.AI_THINKING_MODE;
    delete process.env.AI_THINKING_MIN_MAX_TOKENS;
  }
});

test('updateSettings 备案信息：去空白、折叠换行、长度截断与清空', () => {
  try {
    const saved = updateSettings({
      icpNumber: '  京ICP备12345678号-1  ',
      policeNumber: '京公网安备\n11010502030123号',
    });
    assert.equal(saved.icpNumber, '京ICP备12345678号-1');
    assert.equal(saved.policeNumber, '京公网安备 11010502030123号');
    assert.equal(getIcpNumber(), '京ICP备12345678号-1');
    assert.equal(getPoliceNumber(), '京公网安备 11010502030123号');

    // 超长内容截断到 64 个字符，避免页脚撑破布局。
    const long = `京ICP备${'9'.repeat(80)}号`;
    assert.equal(updateSettings({ icpNumber: long }).icpNumber.length, 64);
    assert.equal(getIcpNumber().length, 64);

    // 空串清除，页脚只保留固定占位高度。
    const cleared = updateSettings({ icpNumber: '', policeNumber: '' });
    assert.equal(cleared.icpNumber, '');
    assert.equal(cleared.policeNumber, '');
    assert.equal(getIcpNumber(), '');
    assert.equal(getPoliceNumber(), '');
  } finally {
    setSetting('icp_number', '');
    setSetting('police_number', '');
  }
});

test('anthropic-beta / anthropic-version 客户端头转发给 Anthropic 上游，且不改变 thinking 注入判定', async () => {
  const resource = addAiResource();
  const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
  const captured = [];
  globalThis.fetch = async (url, init) => {
    captured.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return jsonResponse({ type: 'message', content: [] });
  };
  const last = () => captured.at(-1);
  const send = (body, clientHeaders) =>
    requestWithFailover(aggregate, { body, stream: false, clientHeaders });
  const messages = [{ role: 'user', content: 'hi' }];
  const interleaved = 'interleaved-thinking-2025-05-14';

  // Claude Code 主循环真实发送 interleaved-thinking beta 头。转发一旦回归会静默
  // 破坏交错思考（上游不报错、只是不再交错），所以这里把头的透传锁住。
  await send({ model: 'client-model', max_tokens: 32000, messages }, {
    'anthropic-beta': interleaved,
    'anthropic-version': '2023-06-01',
  });
  assert.equal(last().headers['anthropic-beta'], interleaved);
  assert.equal(last().headers['anthropic-version'], '2023-06-01');
  // 带 beta 头不影响注入判定：预算足够大仍不注入，客户端才能看到（交错）思考流。
  assert.equal(last().body.thinking, undefined);

  // 显式 thinking + beta 头：两者都原样透传，网关不改写。
  await send({ model: 'client-model', max_tokens: 2048, thinking: { type: 'enabled', budget_tokens: 1024 }, messages }, { 'anthropic-beta': interleaved });
  assert.deepEqual(last().body.thinking, { type: 'enabled', budget_tokens: 1024 });
  assert.equal(last().headers['anthropic-beta'], interleaved);

  // 小预算 + beta 头：仍然注入 disabled（beta 头不是「客户端想要思考」的表达）。
  await send(
    { model: 'client-model', max_tokens: 32, messages },
    { 'anthropic-beta': interleaved },
  );
  assert.deepEqual(last().body.thinking, { type: 'disabled' });
  assert.equal(last().headers['anthropic-beta'], interleaved);

  // 客户端没给 anthropic-version 时由网关补默认值；超长 beta 头按 2048 字符截断，
  // 避免把任意长度的客户端输入原样拼进上游请求头。
  await send(
    { model: 'client-model', max_tokens: 32000, messages },
    {
      'anthropic-beta': 'a'.repeat(3000),
    },
  );
  assert.equal(last().headers['anthropic-beta'].length, 2048);
  assert.ok(last().headers['anthropic-version'], '缺省时应补 anthropic-version');

  // OpenAI 上游不发 Anthropic 专有头。
  const openai = addAiResource({ protocol: 'openai' });
  const openaiAggregate = addAiAggregate([openai.id], { strategy: 'first', failover: false });
  await requestWithFailover(openaiAggregate, {
    body: { model: 'client-model', max_tokens: 32000, messages },
    stream: false,
    clientHeaders: { 'anthropic-beta': interleaved },
  });
  assert.equal(last().headers['anthropic-beta'], undefined);
  assert.equal(last().headers['anthropic-version'], undefined);
});

test('网关补的 thinking.disabled 被上游 400 拒绝时去掉字段重试一次', async () => {
  const resource = addAiResource();
  const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return jsonResponse(
        { error: { message: 'thinking.type.disabled is not supported for this model' } },
        400,
      );
    }
    return jsonResponse({ type: 'message', content: [] });
  };

  const { response, resource: used } = await requestWithFailover(aggregate, {
    body: {
      model: 'client-model',
      max_tokens: 100,
      messages: [{ role: 'user', content: 'hi' }],
    },
    stream: false,
  });
  assert.equal(response.status, 200);
  assert.equal(used.id, resource.id);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  assert.equal(bodies[1].thinking, undefined);
});

test('强制工具选择触发的注入被上游 400 拒绝时同样去掉字段重试，并保留 tool_choice', async () => {
  const resource = addAiResource();
  const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return jsonResponse(
        { error: { message: 'thinking.type.disabled is not supported for this model' } },
        400,
      );
    }
    return jsonResponse({ type: 'message', content: [] });
  };

  // 预算 4096 达到阈值，但 tool_choice:any 属于强制工具选择，所以仍然注入；
  // 上游拒绝后重试体必须去掉网关补的 thinking，同时不能顺手改掉客户端自己的 tool_choice。
  const { response } = await requestWithFailover(aggregate, {
    body: {
      model: 'client-model',
      max_tokens: 4096,
      messages: [{ role: 'user', content: 'hi' }],
      tools: [
        { name: 'lookup', description: '查询', input_schema: { type: 'object', properties: {} } },
      ],
      tool_choice: { type: 'any' },
    },
    stream: false,
  });
  assert.equal(response.status, 200);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  assert.deepEqual(bodies[0].tool_choice, { type: 'any' });
  assert.equal(bodies[1].thinking, undefined);
  assert.deepEqual(bodies[1].tool_choice, { type: 'any' });
  assert.equal(bodies[1].max_tokens, 4096);
});

async function runNoInjectionRetryCheck(aggregate, bodies) {
  // 第三种：预算足够大 → 网关根本没注入 thinking，此时即使上游 400 的文案里含
  // "thinking"（例如抱怨客户端 messages 里回传的 thinking 块签名无效），也不该重试。
  // 这条锁住「是否注入靠引用相等判定」的契约：如果 withDefaultThinkingDisabled 在
  // 不注入的分支上多做一次浅拷贝，injectedThinking 会被误判为 true，白付一次
  // 去字段重试往返（删不掉任何东西，上游照样 400）。
  bodies.length = 0;
  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: {
          model: 'client-model',
          max_tokens: 32000,
          messages: [{ role: 'user', content: 'hi' }],
        },
        stream: false,
      }),
    (err) => err instanceof AiUpstreamError && err.status === 400,
  );
  assert.equal(bodies.length, 1, '未注入时不应触发去字段重试');
  assert.equal(bodies[0].thinking, undefined, '大预算且未显式提供时上游体不该有 thinking');
}

test('客户端显式 thinking 或无关 400 不会触发去掉 thinking 的重试', async () => {
  const resource = addAiResource();
  const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return jsonResponse({ error: { message: 'invalid request body' } }, 400);
  };

  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: {
          model: 'client-model',
          max_tokens: 100,
          messages: [{ role: 'user', content: 'hi' }],
        },
        stream: false,
      }),
    (err) => err instanceof AiUpstreamError && err.status === 400,
  );
  assert.equal(bodies.length, 1);

  bodies.length = 0;
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return jsonResponse(
      { error: { message: 'thinking.type.disabled is not supported for this model' } },
      400,
    );
  };
  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: {
          model: 'client-model',
          max_tokens: 100,
          messages: [{ role: 'user', content: 'hi' }],
          thinking: { type: 'disabled' },
        },
        stream: false,
      }),
    (err) => err instanceof AiUpstreamError && err.status === 400,
  );
  assert.equal(bodies.length, 1);
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  await runNoInjectionRetryCheck(aggregate, bodies);
});

test('count_tokens 优先转发 Anthropic 上游并校验返回值', async () => {
  const resource = addAiResource();
  const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
  let captured = null;
  globalThis.fetch = async (url, init) => {
    captured = { url: String(url), body: JSON.parse(init.body), headers: init.headers };
    return jsonResponse({ input_tokens: 231 });
  };

  const res = mockResponse();
  await handleCountTokensRequest({
    res,
    aggregate,
    body: {
      model: 'client-model',
      max_tokens: 100,
      stream: true,
      temperature: 0.7,
      top_p: 0.9,
      top_k: 20,
      messages: [{ role: 'user', content: 'hello' }],
    },
    clientHeaders: {},
  });
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).input_tokens, 231);
  assert.equal(res.headers['x-subdeck-token-estimate'], undefined);
  assert.match(captured.url, /\/v1\/messages\/count_tokens$/);
  assert.equal(captured.body.model, resource.ai.model);
  assert.equal(captured.body.max_tokens, undefined);
  assert.equal(captured.body.stream, undefined);
  assert.equal(captured.body.temperature, undefined);
  assert.equal(captured.body.top_p, undefined);
  assert.equal(captured.body.top_k, undefined);
  assert.deepEqual(captured.body.thinking, { type: 'disabled' });
  assert.equal(captured.headers['x-api-key'], 'test-key');
});

test('count_tokens 在 thinking.disabled 被拒绝时去掉该字段重试', async () => {
  const resource = addAiResource();
  const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
  const bodies = [];
  globalThis.fetch = async (url, init) => {
    bodies.push(JSON.parse(init.body));
    if (bodies.length === 1) {
      return jsonResponse(
        { error: { message: 'thinking.type.disabled is not supported for this model' } },
        400,
      );
    }
    return jsonResponse({ input_tokens: 42 });
  };

  const res = mockResponse();
  await handleCountTokensRequest({
    res,
    aggregate,
    body: {
      model: 'client-model',
      messages: [{ role: 'user', content: 'hello' }],
    },
    clientHeaders: {},
  });
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).input_tokens, 42);
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  assert.equal(bodies[1].thinking, undefined);
});

test('count_tokens 跳过 OpenAI 上游，并记住不支持的上游', async () => {
  const openai = addAiResource({ protocol: 'openai' });
  const openaiAggregate = addAiAggregate([openai.id], { strategy: 'first', failover: false });
  const body = { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] };
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({ input_tokens: 1 });
  };
  const openaiRes = mockResponse();
  await handleCountTokensRequest({
    res: openaiRes,
    aggregate: openaiAggregate,
    body,
    clientHeaders: {},
  });
  assert.equal(openaiRes.statusCode, 200);
  assert.equal(JSON.parse(openaiRes.body).input_tokens, estimateAnthropicTokens(body));
  assert.equal(openaiRes.headers['x-subdeck-token-estimate'], '1');
  assert.equal(calls, 0);

  const anthropic = addAiResource();
  const aggregate = addAiAggregate([anthropic.id], { strategy: 'first', failover: false });
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({ error: { message: 'not found' } }, 404);
  };
  const first = mockResponse();
  await handleCountTokensRequest({ res: first, aggregate, body, clientHeaders: {} });
  assert.equal(first.statusCode, 200);
  assert.equal(JSON.parse(first.body).input_tokens, estimateAnthropicTokens(body));
  assert.equal(first.headers['x-subdeck-token-estimate'], '1');
  assert.equal(calls, 1);

  const second = mockResponse();
  await handleCountTokensRequest({ res: second, aggregate, body, clientHeaders: {} });
  assert.equal(JSON.parse(second.body).input_tokens, estimateAnthropicTokens(body));
  assert.equal(calls, 1);
});

test('count_tokens 拒绝非法的 input_tokens 类型并回退本地估算', async () => {
  const body = {
    model: 'client-model',
    messages: [{ role: 'user', content: 'hello' }],
  };
  const expected = estimateAnthropicTokens(body);
  for (const value of [null, '', true, [], '12', 1.5, -1]) {
    resetAiGatewayState();
    const resource = addAiResource();
    const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
    let calls = 0;
    globalThis.fetch = async () => {
      calls += 1;
      return jsonResponse({ input_tokens: value });
    };
    const res = mockResponse();
    await handleCountTokensRequest({ res, aggregate, body, clientHeaders: {} });
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).input_tokens, expected);
    assert.equal(calls, 1);
  }
});

test('count_tokens 每次独立抽样、不推进任何游标', async () => {
  const a = addAiResource();
  const b = addAiResource();
  const aggregate = aiAggregateConfig([a.id, b.id], { failover: true });
  const body = { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] };
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body).model);
    return jsonResponse({ input_tokens: 7 });
  };
  setAiGatewayRandomSource(() => 0.99); // 等权 2 模型时每次都应抽中第 2 个
  try {
    for (let index = 0; index < 3; index += 1) {
      const res = mockResponse();
      await handleCountTokensRequest({ res, aggregate, body, clientHeaders: {} });
      assert.equal(res.statusCode, 200);
      assert.equal(JSON.parse(res.body).input_tokens, 7);
    }
    // 消息请求同样独立抽样，仍固定第 2 个；不存在 count_tokens 推进的游标。
    for (let index = 0; index < 2; index += 1) {
      const { resource } = await requestWithFailover(aggregate, {
        body: {
          model: 'client-model',
          max_tokens: 16,
          messages: [{ role: 'user', content: 'hi' }],
        },
        stream: false,
      });
      assert.equal(resource.id, b.id);
    }
  } finally {
    setAiGatewayRandomSource(null);
  }
  assert.deepEqual(calls, Array(5).fill(b.ai.model));
});

test('count_tokens 跳过非 Anthropic 端点目标，仍会在 Anthropic 目标上计数', async () => {
  const openai = addAiResource({ protocol: 'openai' });
  const anthropic = addAiResource();
  const aggregate = aiAggregateConfig([openai.id, anthropic.id], { failover: false });
  const body = { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] };
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({ input_tokens: 42 });
  };

  setAiGatewayRandomSource(() => 0); // 抽中第 1 个 OpenAI 模型
  try {
    const res = mockResponse();
    await handleCountTokensRequest({ res, aggregate, body, clientHeaders: {} });
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).input_tokens, 42);
    assert.equal(res.headers['x-subdeck-token-estimate'], undefined);
    assert.equal(calls, 1, '非 Anthropic 目标被过滤，Anthropic 目标正常计数');
  } finally {
    setAiGatewayRandomSource(null);
  }
});

test('count_tokens failover=true 时在 Anthropic 端点中按抽样顺序尝试', async () => {
  const openai = addAiResource({ protocol: 'openai' });
  const firstAnthropic = addAiResource();
  const secondAnthropic = addAiResource();
  const aggregate = aiAggregateConfig([openai.id, firstAnthropic.id, secondAnthropic.id], {
    failover: true,
  });
  const body = { model: 'client-model', messages: [{ role: 'user', content: 'hello' }] };
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (calls.length === 1) return jsonResponse({ error: { message: 'not found' } }, 404);
    return jsonResponse({ input_tokens: 99 });
  };

  setAiGatewayRandomSource(() => 0); // 抽样顺序 [openai, firstAnthropic, secondAnthropic]
  try {
    const res = mockResponse();
    await handleCountTokensRequest({ res, aggregate, body, clientHeaders: {} });
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).input_tokens, 99);
  } finally {
    setAiGatewayRandomSource(null);
  }
  assert.equal(calls.length, 2);
  assert.match(calls[0], /\/v1\/messages\/count_tokens$/);
  assert.match(calls[1], /\/v1\/messages\/count_tokens$/);
});

test('readResponseText 在响应体停顿时按超时中止', async () => {
  const stalled = new Response(
    new ReadableStream({
      start() {
        /* 不产生任何数据，模拟上游只回了响应头 */
      },
    }),
  );
  const started = Date.now();
  // 超时定时器是 unref 的；测试里保留一个 ref 定时器，避免事件循环提前退出。
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(
      () => readResponseText(stalled, undefined, { timeoutMs: 30 }),
      (err) => err instanceof AiUpstreamError && err.status === 504 && /读取超时/.test(err.message),
    );
  } finally {
    clearTimeout(keepAlive);
  }
  assert.ok(Date.now() - started < 2000);
});

test('上游 HTTP 200 返回错误体时统一映射为 502 且不泄漏详情', async () => {
  const key = 'sk-secret-200-error';
  const baseUrl = 'http://127.0.0.1:4567';
  for (const inbound of ['anthropic', 'openai']) {
    for (const protocol of ['anthropic', 'openai']) {
      for (const stream of [false, true]) {
        resetAiGatewayState();
        const resource = addAiResource({
          protocol,
          key,
          baseUrl,
          allowPrivate: true,
        });
        const aggregate = addAiAggregate([resource.id], { strategy: 'first', failover: false });
        const payload =
          protocol === 'anthropic'
            ? {
                type: 'error',
                error: {
                  type: 'api_error',
                  message: `bad ${key} at ${baseUrl}/v1/messages`,
                },
              }
            : {
                error: {
                  message: `bad ${key} at ${baseUrl}/v1/chat/completions`,
                },
              };
        globalThis.fetch = async () => jsonResponse(payload);
        const res = mockResponse();
        const body = {
          model: 'client-model',
          messages: [{ role: 'user', content: 'hi' }],
          ...(inbound === 'anthropic' ? { max_tokens: 100 } : {}),
          stream,
        };
        const call =
          inbound === 'anthropic'
            ? handleMessagesRequest({ res, aggregate, body, clientHeaders: {} })
            : handleChatCompletionsRequest({ res, aggregate, body, clientHeaders: {} });
        await assert.rejects(
          () => call,
          (err) => {
            assert.ok(err instanceof AiUpstreamError);
            assert.equal(err.status, 502);
            assert.equal(err.retryable, false);
            assert.match(err.message, /AI 上游返回错误响应/);
            assert.doesNotMatch(err.message, /sk-secret|127\.0\.0\.1/);
            assert.match(err.detail, /bad/);
            assert.doesNotMatch(err.detail, /sk-secret|127\.0\.0\.1/);
            return true;
          },
        );
        assert.equal(res.statusCode, 0);
      }
    }
  }
});

test('collectGatewayTokens 收集多个认证头并去重', () => {
  assert.deepEqual(
    collectGatewayTokens(
      {
        'x-api-key': 'wrong',
        authorization: 'Bearer right',
        'x-access-token': 'header-token',
      },
      'right',
    ),
    ['wrong', 'right', 'header-token'],
  );
  assert.deepEqual(collectGatewayTokens({ authorization: 'Basic abc' }, ''), []);
  assert.deepEqual(collectGatewayTokens({}, '  spaced  '), ['spaced']);
});

test('setGatewayRequestId 写入 request-id 与 x-request-id', () => {
  const res = {
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value;
    },
  };
  const id = setGatewayRequestId(res);
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.equal(res.headers['request-id'], id);
  assert.equal(res.headers['x-request-id'], id);

  assert.equal(setGatewayRequestId(res, 'fixed-id'), 'fixed-id');
  assert.equal(res.headers['request-id'], 'fixed-id');
  assert.equal(res.headers['x-request-id'], 'fixed-id');
});

test('sendModels 与 sendModel 共用过滤逻辑并支持 URL 解码', () => {
  const resource = addAiResource();
  const disabled = addAiResource({ enabled: false });
  const noKey = addAiResource({ key: '' });
  const aggregate = addAiAggregate([resource.id, disabled.id, noKey.id], {
    strategy: 'first',
  });

  const listRes = mockResponse();
  sendModels(listRes, aggregate);
  const list = JSON.parse(listRes.body);
  // 2.6.0：/v1/models 列出目标行的全部 mappings（测试资源含公共别名）。
  assert.deepEqual(
    list.data.map((item) => item.id).sort(),
    [resource.ai.model, 'client-model', 'x'].sort(),
  );
  const model = list.data.find((item) => item.id === resource.ai.model);
  assert.equal(model.type, 'model');
  assert.equal(model.object, 'model');

  const detailRes = mockResponse();
  sendModel(detailRes, aggregate, encodeURIComponent(model.id));
  assert.equal(detailRes.statusCode, 200);
  assert.deepEqual(JSON.parse(detailRes.body), model);

  const missingRes = mockResponse();
  sendModel(missingRes, aggregate, 'missing-model');
  assert.equal(missingRes.statusCode, 404);

  const badRes = mockResponse();
  sendModel(badRes, aggregate, '%E0%A4%A');
  assert.equal(badRes.statusCode, 400);
});

test('testAiUpstream 使用已保存的密钥并校验响应格式', async () => {
  const resource = findResourceById(addAiResource({ key: 'stored-key' }).id);
  let authHeader = '';
  let capturedBody = null;
  globalThis.fetch = async (url, init) => {
    authHeader = init.headers['x-api-key'];
    capturedBody = JSON.parse(init.body);
    return jsonResponse({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'pong' }],
    });
  };
  const result = await testAiUpstream({ resource, ai: resource.ai });
  assert.equal(result.ok, true);
  assert.equal(result.protocol, 'anthropic');
  assert.equal(result.model, resource.ai.model);
  assert.equal(authHeader, 'stored-key');
  assert.equal(capturedBody.thinking, undefined);

  globalThis.fetch = async () => jsonResponse({ unexpected: true });
  await assert.rejects(
    () => testAiUpstream({ resource, ai: resource.ai }),
    (err) => err instanceof HttpError && err.status === 502,
  );
});

test('testAiUpstream 返回脱敏后的上游详情，供管理端排障', async () => {
  const resource = findResourceById(addAiResource({ key: 'sk-secret-key-123456' }).id);
  globalThis.fetch = async () =>
    jsonResponse({ error: { message: 'invalid key sk-secret-key-123456' } }, 401);
  await assert.rejects(
    () => testAiUpstream({ resource, ai: resource.ai }),
    (err) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 502);
      assert.match(err.message, /invalid key/);
      assert.doesNotMatch(err.message, /sk-secret-key-123456/);
      return true;
    },
  );
});

test('sanitizeUpstreamError 移除密钥与 Bearer token', () => {
  const text = sanitizeUpstreamError(
    'Authorization: Bearer abc.def.ghi api_key="sk-abcdef123456" sk-ant-api03-secret',
    ['sk-ant-api03-secret'],
  );
  assert.doesNotMatch(text, /abc\.def\.ghi/);
  assert.doesNotMatch(text, /sk-abcdef123456/);
  assert.doesNotMatch(text, /sk-ant-api03-secret/);
  assert.match(text, /\[redacted\]/);
});

test('sanitizeUpstreamError 覆盖 Bearer; / x-api-access-key / app.token / token 字段', () => {
  const text = sanitizeUpstreamError(
    'Authorization: Bearer;tok.abc x-api-access-key: access-secret x-api-app-id: app-123 ' +
      'app.token: app-tok-token {"token":"json-tok-123"} {"access_token":"access-tok-456"} ' +
      'Bearer; lone',
  );
  for (const leaked of [
    'tok.abc',
    'access-secret',
    'app-123',
    'app-tok-token',
    'json-tok-123',
    'access-tok-456',
  ]) {
    assert.equal(text.includes(leaked), false, leaked);
  }
  assert.match(text, /Bearer \[redacted\]/);
  assert.match(text, /x-api-access-key: \[redacted\]/);
  assert.match(text, /x-api-app-id: \[redacted\]/);
  assert.match(text, /app\.token: \[redacted\]/);
  assert.match(text, /"token":"\[redacted\]"/);
});

test('sanitizeUpstreamError 组合 Key 的 appid 与 token 片段全部脱敏', () => {
  const text = sanitizeUpstreamError(
    'invalid token: token-test appid=appid-test full=appid-test|token-test',
    upstreamSecretCandidates('appid-test|token-test'),
  );
  assert.equal(text.includes('token-test'), false);
  assert.equal(text.includes('appid-test'), false);
  assert.equal(text.includes('[redacted]'), true);
  assert.deepEqual(upstreamSecretCandidates('plain-key'), ['plain-key']);
  assert.deepEqual(upstreamSecretCandidates(''), []);
});

test('sanitizeUpstreamError 按长度优先移除上游地址、host 与端口', () => {
  const baseUrl = 'http://127.0.0.1:4567';
  const text = sanitizeUpstreamError(
    `failed ${baseUrl}/v1/messages api_key="sk-secret-123456" Authorization: Bearer tok.abc`,
    ['sk-secret-123456'],
    [baseUrl, '127.0.0.1:4567', '127.0.0.1'],
  );
  assert.doesNotMatch(text, /127\.0\.0\.1/);
  assert.doesNotMatch(text, /4567/);
  assert.match(text, /\[redacted-upstream\]/);
  assert.match(text, /\[redacted\]/);
  assert.match(text, /Bearer \[redacted\]/);
});

test('sanitizeUpstreamError 大小写不敏感脱敏主机、端口与完整 URL', () => {
  const candidates = ['https://api.example.com', 'api.example.com', 'api.example.com:443'];
  const hostPort = sanitizeUpstreamError(
    'dial tcp API.EXAMPLE.COM:443: connect failed',
    [],
    candidates,
  );
  assert.doesNotMatch(hostPort, /example\.com/i);
  assert.equal(hostPort, 'dial tcp [redacted-upstream]: connect failed');

  const mixedCase = sanitizeUpstreamError('Error at Api.Example.Com/v1/messages', [], candidates);
  assert.doesNotMatch(mixedCase, /example\.com/i);
  assert.equal(mixedCase, 'Error at [redacted-upstream]/v1/messages');

  const upperUrl = sanitizeUpstreamError(
    'POST HTTPS://API.EXAMPLE.COM/V1/MESSAGES failed',
    [],
    ['https://api.example.com/v1/messages'],
  );
  assert.doesNotMatch(upperUrl, /example\.com/i);
  assert.equal(upperUrl, 'POST [redacted-upstream] failed');
});

test('sanitizeUpstreamError 极短主机名按主机名标签边界匹配', () => {
  assert.equal(
    sanitizeUpstreamError('failure in main ai chain', [], ['ai']),
    'failure in main [redacted-upstream] chain',
  );
});

test('sanitizeUpstreamError 保留 IPv6 脱敏与先脱敏后截断的顺序', () => {
  const ipv6 = sanitizeUpstreamError(
    '源地址 [::1]:9 指向本地网络，已阻止',
    [],
    ['http://[::1]:9', '[::1]:9', '[::1]', '::1'],
  );
  assert.doesNotMatch(ipv6, /::1/);
  assert.equal(ipv6, '源地址 [redacted-upstream] 指向本地网络，已阻止');

  const prefix = 'x'.repeat(295);
  const truncated = sanitizeUpstreamError(`${prefix}127.0.0.1 rest`, [], ['127.0.0.1']);
  assert.doesNotMatch(truncated, /127\.0\.0/);
  assert.ok(truncated.endsWith('…'));
});

test('sanitizeUpstreamError 密钥替换保持区分大小写', () => {
  const text = sanitizeUpstreamError('TopSecretValue and TOPSECRETVALUE', ['TopSecretValue']);
  assert.equal(text, '[redacted] and TOPSECRETVALUE');
});

test('requestWithFailover 放行私网上游并脱敏错误中的上游主机', async () => {
  // 2026-11-26 用户口径：AI 上游 allowPrivate 恒 true，私网/本机地址不再被 SSRF 拦截。
  const allowed = addAiResource({
    key: 'key-private-allowed',
    baseUrl: 'http://127.0.0.1:9',
    allowPrivate: false,
  });
  const aggregate = addAiAggregate([allowed.id], { failover: false });

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('connect ECONNREFUSED 127.0.0.1:9');
  };

  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
        stream: false,
      }),
    (err) => {
      assert.ok(err instanceof AiUpstreamError);
      assert.equal(err.status, 502);
      assert.doesNotMatch(err.message, /127\.0\.0\.1/);
      assert.doesNotMatch(err.message, /已阻止/);
      return true;
    },
  );
  assert.equal(calls, 1, '私网上游应实际发起一次请求');
});

function mockResponse() {
  return {
    headersSent: false,
    writableEnded: false,
    statusCode: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.statusCode = status;
      this.headers = headers || {};
    },
    end(body) {
      this.body = body || '';
      this.writableEnded = true;
    },
  };
}

test('sendAnthropicError 保留 405 与 502 状态码', () => {
  for (const status of [405, 502]) {
    const res = mockResponse();
    sendAnthropicError(res, status, 'test');
    assert.equal(res.statusCode, status);
    assert.equal(JSON.parse(res.body).type, 'error');
  }
});

test('sendGatewayInfo 返回 mode/targets/endpoints 且不泄露内部字段', () => {
  const a = addAiResource();
  const aggregate = aiAggregateConfig([a.id], { strategy: 'first' });
  const res = mockResponse();
  sendGatewayInfo(res, aggregate);
  const info = JSON.parse(res.body);
  assert.equal(info.kind, 'ai');
  assert.equal(info.mode, 'primary_backup');
  assert.equal(Object.hasOwn(info, 'scene'), false, '旧 scene 不再出现在公开 info');
  assert.equal(info.enabled, true);
  assert.deepEqual(
    info.targets,
    a.ai.models[0].mappings.map((name) => ({ name, type: 'chat' })),
    '目标摘要按对外名逐条列出',
  );
  assert.deepEqual(info.inbound_protocols, ['anthropic', 'openai', 'openai-responses']);
  assert.equal(info.endpoints.messages, `/cc/${aggregate.slug}/v1/messages`);
  assert.equal(info.endpoints.chat_completions, `/cc/${aggregate.slug}/v1/chat/completions`);
  assert.equal(info.endpoints.responses, `/cc/${aggregate.slug}/v1/responses`);
  assert.equal(info.endpoints.responses_compact, `/cc/${aggregate.slug}/v1/responses/compact`);
  assert.equal(info.endpoints.count_tokens, `/cc/${aggregate.slug}/v1/messages/count_tokens`);
  assert.equal(info.endpoints.models, `/cc/${aggregate.slug}/v1/models`);
  // 不泄露 priority/weight/健康/冷却/内部资源 id/token。
  for (const key of ['priority', 'weight', 'healthy', 'cooldown', 'id', 'strategy', 'failover']) {
    assert.equal(Object.hasOwn(info, key), false, key);
  }
  for (const target of info.targets) {
    assert.deepEqual(Object.keys(target).sort(), ['name', 'type']);
  }
  assert.doesNotMatch(res.body, /test-key|baseUrl|apiKey/);
});

test('sendModels 的 /v1/models 输出不新增 weight 字段', () => {
  const resource = addAiResource();
  const aggregate = aiAggregateConfig([resource.id], {
    modelWeights: { [resource.id]: 77 },
  });
  const res = mockResponse();
  sendModels(res, aggregate);
  const list = JSON.parse(res.body);
  assert.ok(list.data.length >= 1);
  assert.equal(Object.hasOwn(list.data[0], 'weight'), false);
  assert.ok(list.data.some((item) => item.id === resource.ai.model));
});

test('sanitizeSseErrorBlock 脱敏流式 error 事件中的密钥与上游地址', () => {
  const block =
    'event: error\ndata: {"type":"error","error":{"type":"api_error","message":"upstream sk-instream-secret-9a7b6c5d and custom-secret-xyz at http://127.0.0.1:4567/v1/messages?token=sk-instream-secret-9a7b6c5d"}}';
  const out = sanitizeSseErrorBlock(
    block,
    ['http://127.0.0.1:4567/v1/messages', '127.0.0.1:4567', '127.0.0.1'],
    ['custom-secret-xyz'],
  );
  assert.ok(out.startsWith('event: error\n'));
  const payload = JSON.parse(out.split('data: ')[1]);
  assert.equal(payload.type, 'error');
  assert.equal(payload.error.type, 'api_error');
  assert.doesNotMatch(out, /sk-instream/);
  assert.doesNotMatch(out, /custom-secret-xyz/);
  assert.doesNotMatch(out, /127\.0\.0\.1/);
  assert.match(out, /\[redacted/);
});

test('sanitizeSseErrorBlock 忽略非 error 事件，非法 JSON 回退为通用错误', () => {
  assert.equal(sanitizeSseErrorBlock('event: message_start\ndata: {"type":"message_start"}'), null);
  const fallback = sanitizeSseErrorBlock(
    'event: error\ndata: {not json custom-secret-xyz at 127.0.0.1',
    ['127.0.0.1'],
    ['custom-secret-xyz'],
  );
  const payload = JSON.parse(fallback.split('data: ')[1]);
  assert.equal(payload.type, 'error');
  assert.equal(payload.error.message, '上游流式响应返回错误');
  assert.doesNotMatch(fallback, /custom-secret-xyz|127\.0\.0\.1/);
});

test('sanitizeSseErrorBlock 对标量、数组和无法识别的结构回退为通用错误', () => {
  const secrets = ['custom-secret-xyz'];
  const redactions = ['127.0.0.1'];
  for (const data of [
    '"custom-secret-xyz at 127.0.0.1"',
    'null',
    '123',
    'true',
    '["custom-secret-xyz"]',
    '{"detail":"custom-secret-xyz at 127.0.0.1"}',
  ]) {
    const out = sanitizeSseErrorBlock(`event: error\ndata: ${data}`, redactions, secrets);
    assert.ok(out);
    const payload = JSON.parse(out.split('data: ')[1]);
    assert.equal(payload.type, 'error');
    assert.equal(payload.error.message, '上游流式响应返回错误');
    assert.doesNotMatch(out, /custom-secret|127\.0\.0\.1/);
  }
});

test('sanitizeSseErrorBlock 重建错误对象，丢弃未知字段并处理数组', () => {
  const secrets = ['custom-secret-xyz'];
  const redactions = ['http://127.0.0.1:4567', '127.0.0.1:4567'];
  const cases = [
    [
      '{"type":"error","error":["custom-secret-xyz","http://127.0.0.1:4567"]}',
      '上游流式响应返回错误',
    ],
    [
      '{"type":"error","error":{"type":"api_error","message":"boom custom-secret-xyz at http://127.0.0.1:4567","upstream":"http://127.0.0.1:4567","token":"custom-secret-xyz"}}',
      'boom',
    ],
    [
      '{"error":{"type":"api_error","message":"boom custom-secret-xyz at http://127.0.0.1:4567","upstream":"http://127.0.0.1:4567"}}',
      'boom',
    ],
  ];
  for (const [data, text] of cases) {
    const out = sanitizeSseErrorBlock(`event: error\ndata: ${data}`, redactions, secrets);
    assert.ok(out);
    const payload = JSON.parse(out.split('data: ')[1]);
    assert.equal(payload.type, 'error');
    assert.equal(payload.error.type, 'api_error');
    assert.match(payload.error.message, new RegExp(text));
    assert.deepEqual(Object.keys(payload.error).sort(), ['message', 'type']);
    assert.doesNotMatch(out, /custom-secret|127\.0\.0\.1|"upstream"|"token"/);
  }
});

test('sanitizeSseErrorBlock 识别缺少 event 行的错误 data，未带 type 的 data 降级为通用错误', () => {
  const out = sanitizeSseErrorBlock(
    'data: {"type":"error","error":{"type":"api_error","message":"secret custom-secret-xyz"}}',
    [],
    ['custom-secret-xyz'],
  );
  assert.ok(out);
  assert.doesNotMatch(out, /custom-secret-xyz/);
  assert.equal(sanitizeSseErrorBlock('data: {"type":"message_start"}'), null);
  const untyped = sanitizeSseErrorBlock('data: {"hello":"world"}');
  assert.ok(untyped, '无 event 行且缺少 type 的 data 不是合法 Anthropic 事件');
  assert.equal(JSON.parse(untyped.split('data: ')[1]).error.message, '上游流式响应返回错误');
  // 有 event 行的普通事件即使 data 没 type 也保持透传，避免破坏兼容上游。
  assert.equal(sanitizeSseErrorBlock('event: message_start\ndata: {"hello":"world"}'), null);
});

test('sanitizeSseErrorBlock 拦截无 event 行的标量/数组与大小写错误事件', () => {
  const secrets = ['custom-secret-xyz'];
  const redactions = ['http://127.0.0.1:4567'];
  for (const block of [
    'data: "custom-secret-xyz at http://127.0.0.1:4567"',
    'data: [{"error":{"message":"custom-secret-xyz at http://127.0.0.1:4567"}}]',
    'data: custom-secret-xyz at http://127.0.0.1:4567',
  ]) {
    const out = sanitizeSseErrorBlock(block, redactions, secrets);
    assert.ok(out, `应拦截：${block.slice(0, 40)}`);
    assert.equal(JSON.parse(out.split('data: ')[1]).error.message, '上游流式响应返回错误');
    assert.doesNotMatch(out, /custom-secret|127\.0\.0\.1/);
  }

  const mixedCase = sanitizeSseErrorBlock(
    'event: Error\ndata: {"type":"Error","message":"custom-secret-xyz at http://127.0.0.1:4567"}',
    redactions,
    secrets,
  );
  assert.ok(mixedCase);
  assert.doesNotMatch(mixedCase, /custom-secret|127\.0\.0\.1/);

  // 合法的 data-only Anthropic 事件与 [DONE] 保持透传。
  assert.equal(sanitizeSseErrorBlock('data: {"type":"ping"}'), null);
  assert.equal(sanitizeSseErrorBlock('data: [DONE]'), null);
});

test('sanitizeSseErrorBlock 不把 error:null/false/0/"" 占位当成错误', () => {
  // 正常 message_delta 帧常见 error 占位字段，误判会中断整个流。
  for (const value of ['null', 'false', '0', '""', '{}', '[]', '{"code":0}', '{"code":"0"}']) {
    const block = `event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"error":${value}}`;
    assert.equal(sanitizeSseErrorBlock(block), null, `error:${value}`);
  }
  // 真正的错误对象仍要拦截并脱敏。
  const out = sanitizeSseErrorBlock(
    'event: message_delta\ndata: {"type":"message_delta","error":{"type":"api_error","message":"boom custom-secret-xyz"}}',
    [],
    ['custom-secret-xyz'],
  );
  assert.ok(out);
  assert.doesNotMatch(out, /custom-secret-xyz/);
});

test('sanitizeSseErrorBlock 把带 type/event 行的 error:null + message 按错误脱敏', () => {
  const secret = 'custom-secret-xyz';
  const origin = 'http://127.0.0.1:4567';
  const payload = JSON.stringify({
    type: 'message',
    error: null,
    message: `placeholder-typed ${secret} at ${origin}`,
    token: secret,
  });
  const shapes = [
    `data: ${payload}`,
    `event: message\ndata: ${payload}`,
    `event: ping\ndata: ${payload}`,
  ];
  for (const block of shapes) {
    const out = sanitizeSseErrorBlock(block, [origin], [secret]);
    assert.ok(out, block);
    assert.match(out, /event: error/);
    assert.match(out, /placeholder-typed/);
    assert.doesNotMatch(out, /custom-secret|127\.0\.0\.1|"token"/);
  }
});

test('sanitizeSseErrorBlock 不原样转发无 data 行的未知文本', () => {
  const secret = 'custom-secret-xyz';
  const origin = 'http://127.0.0.1:4567';
  const shapes = [
    `upstream proxy error key=${secret} at ${origin}`,
    `X-Secret: ${secret} at ${origin}`,
    ` data: {"type":"message_start","message":"${secret} at ${origin}"}`,
    `{"error":"${secret} at ${origin}"}`,
  ];
  for (const block of shapes) {
    const out = sanitizeSseErrorBlock(block, [origin], [secret]);
    assert.ok(out, block);
    assert.match(out, /event: error/, block);
    assert.doesNotMatch(out, /custom-secret|127\.0\.0\.1/, block);
  }
  // 纯注释块可能是 keep-alive，脱敏后保留注释，不当作错误中断流。
  const comment = sanitizeSseErrorBlock(`: keep-alive ${secret} at ${origin}`, [origin], [secret]);
  assert.ok(comment);
  assert.match(comment, /^:/);
  assert.doesNotMatch(comment, /custom-secret|127\.0\.0\.1/);
  // [DONE] 本身保持透传，但夹带未知行时仍要按合法字段重建。
  assert.equal(sanitizeSseErrorBlock('data: [DONE]'), null);
  const done = sanitizeSseErrorBlock(`data: [DONE]\nX-Secret: ${secret}`, [origin], [secret]);
  assert.ok(done);
  assert.match(done, /data: \[DONE\]/);
  assert.doesNotMatch(done, /custom-secret|X-Secret/);
});

test('sanitizeSseErrorBlock 脱敏正常事件中的注释与 id，丢弃未知行', () => {
  const secret = 'custom-secret-xyz';
  const origin = 'http://127.0.0.1:4567';
  const block = [
    'event: message_delta',
    'id: trace custom-secret-xyz',
    'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}',
    ': debug custom-secret-xyz at http://127.0.0.1:4567',
    'X-Secret: custom-secret-xyz',
  ].join('\n');
  const out = sanitizeSseErrorBlock(block, [origin], [secret]);
  assert.ok(out);
  assert.match(out, /^event: message_delta/);
  assert.match(out, /^data: \{"type":"message_delta"/m);
  assert.match(out, /^: debug/m);
  assert.doesNotMatch(out, /custom-secret|127\.0\.0\.1|X-Secret/);
});

test('sanitizeSseErrorBlock 拦截 event 名夹带敏感值与非法 data', () => {
  const secret = 'custom-secret-xyz';
  const origin = 'http://127.0.0.1:4567';
  const shapes = [
    `event: message_start ${secret} at ${origin}\ndata: {"type":"message_start","message":{"id":"msg_1"}}`,
    `event: message_start\ndata: ["${secret}","${origin}"]`,
    `event: message_start\ndata: "${secret} at ${origin}"`,
    `event: message_start\ndata: upstream proxy error ${secret} at ${origin}`,
    `event: message_start\ndata: [DONE]\nX-Secret: ${secret} at ${origin}`,
    `event: ${secret}\ndata: {"type":"ping"}`,
  ];
  for (const block of shapes) {
    const out = sanitizeSseErrorBlock(block, [origin], [secret]);
    assert.ok(out, block);
    assert.doesNotMatch(out, /custom-secret|127\.0\.0\.1/, block);
  }
  // 裸事件名 + 正常 data 仍按纯中继透传。
  assert.equal(sanitizeSseErrorBlock('event: message_start\ndata: {"type":"message_start"}'), null);
});

function assertSseDonePassThroughTail(secret, origin) {
  // 纯文本心跳不是错误：无额外行时原样透传，有额外行时按合法字段重建。
  assert.equal(sanitizeSseErrorBlock('data: ping'), null);
  assert.equal(sanitizeSseErrorBlock('event: message\ndata: HEARTBEAT'), null);
  const pingBlock = sanitizeSseErrorBlock(
    `data: keep-alive\nX-Secret: ${secret} at ${origin}`,
    [origin],
    [secret],
  );
  assert.ok(pingBlock);
  assert.match(pingBlock, /^data: keep-alive/m);
  assert.doesNotMatch(pingBlock, /custom-secret|127\.0\.0\.1|X-Secret/);
  // event 名本身命中脱敏规则时仍要重建，不能借 [DONE] 或心跳透传密钥。
  for (const doneData of ['[DONE]', 'ping']) {
    const secretEvent = sanitizeSseErrorBlock(
      `event: ${secret}\ndata: ${doneData}`,
      [origin],
      [secret],
    );
    assert.ok(secretEvent, doneData);
    assert.doesNotMatch(secretEvent, /custom-secret|127\.0\.0\.1/, doneData);
  }
  // 心跳必须整串匹配；近似文本仍按非 JSON data 降级，不能借心跳放行敏感文本。
  const nearPing = sanitizeSseErrorBlock(`data: ping ${secret} at ${origin}`, [origin], [secret]);
  assert.match(nearPing, /^event: error/);
  assert.match(nearPing, /上游流式响应返回错误/);
  assert.doesNotMatch(nearPing, /custom-secret|127\.0\.0\.1/);
  // 错误事件下的纯文本 data 仍按错误脱敏，不能当心跳跳过。
  const pingError = sanitizeSseErrorBlock(
    `event: error\ndata: ping ${secret} at ${origin}`,
    [origin],
    [secret],
  );
  assert.match(pingError, /^event: error/);
  assert.match(pingError, /上游流式响应返回错误/);
}

test('sanitizeSseErrorBlock 任何非 error 事件下的 [DONE] 都按结束标记透传', () => {
  // 与其他流式路径保持一致：具名但非 error 的事件 + [DONE] 不是错误。
  assert.equal(sanitizeSseErrorBlock('event: message\ndata: [DONE]'), null);
  assert.equal(sanitizeSseErrorBlock('event: message_start\ndata: [DONE]\n\n'), null);
  // 块内夹带未知行时仍按合法字段重建，并丢弃敏感行。
  const secret = 'custom-secret-xyz';
  const origin = 'http://127.0.0.1:4567';
  const out = sanitizeSseErrorBlock(
    `event: message\ndata: [DONE]\nX-Secret: ${secret} at ${origin}`,
    [origin],
    [secret],
  );
  assert.ok(out);
  assert.match(out, /^event: message/);
  assert.match(out, /^data: \[DONE\]/m);
  assert.doesNotMatch(out, /custom-secret|127\.0\.0\.1|X-Secret/);
  // `event: error` + [DONE] 是矛盾形状，继续按错误降级。
  const errorBlock = sanitizeSseErrorBlock('event: error\ndata: [DONE]');
  assert.match(errorBlock, /^event: error/);
  assert.match(errorBlock, /上游流式响应返回错误/);

  assertSseDonePassThroughTail(secret, origin);
});

test('isSseKeepAliveFrame 识别纯文本心跳并排除错误事件', () => {
  for (const data of ['ping', 'PONG', ' keep-alive ', 'keepalive', 'heartbeat', 'noop']) {
    assert.equal(isSseKeepAliveFrame({ event: '', data }), true, data);
    assert.equal(isSseKeepAliveFrame({ event: 'message', data }), true, data);
  }
  // 错误事件里的纯文本 data 不能当心跳跳过。
  assert.equal(isSseKeepAliveFrame({ event: 'error', data: 'ping' }), false);
  assert.equal(isSseKeepAliveFrame({ event: 'ERROR', data: 'ping' }), false);
  // 其他非 JSON data、空值和非法输入仍按原有逻辑处理。
  assert.equal(isSseKeepAliveFrame({ event: '', data: 'oops' }), false);
  assert.equal(isSseKeepAliveFrame({ event: '', data: '[DONE]' }), false);
  assert.equal(isSseKeepAliveFrame({ event: '', data: '' }), false);
  // 只接受整串心跳 token；前缀/近似文本可能夹带上游密钥或地址，必须继续报错。
  assert.equal(isSseKeepAliveFrame({ event: '', data: 'ping sk-should-not-leak' }), false);
  assert.equal(isSseKeepAliveFrame({ event: '', data: 'http://127.0.0.1:4567' }), false);
  assert.equal(isSseKeepAliveFrame({ event: '', data: 'ping-pong' }), false);
  assert.equal(isSseKeepAliveFrame({ event: '', data: 'keep alive' }), false);
  assert.equal(isSseKeepAliveFrame(null), false);
  assert.equal(isSseKeepAliveFrame('ping'), false);
});

test('sanitizeSseErrorBlock 兼容 CR 与 CRLF 行终止符', () => {
  const secrets = ['custom-secret-xyz'];
  for (const eol of ['\r', '\r\n']) {
    const out = sanitizeSseErrorBlock(
      [
        'event: error',
        'data: {"type":"error","error":{"message":"boom custom-secret-xyz at http://127.0.0.1:4567","token":"custom-secret-xyz"}}',
        '',
      ].join(eol),
      ['http://127.0.0.1:4567'],
      secrets,
    );
    assert.ok(out, `eol=${JSON.stringify(eol)}`);
    assert.match(out, /boom/);
    assert.doesNotMatch(out, /custom-secret|127\.0\.0\.1|"token"/);
  }
  // 正常的 CR-only 事件仍然原样透传（返回 null 表示不重写）。
  assert.equal(
    sanitizeSseErrorBlock('event: message_delta\rdata: {"type":"message_delta"}\r\r'),
    null,
  );
});

test('error:true 被当作真实错误并脱敏', () => {
  const block = sanitizeSseErrorBlock(
    'event: message\ndata: {"type":"message","error":true,"token":"custom-secret-xyz","upstream":"http://127.0.0.1:4567"}',
    ['http://127.0.0.1:4567'],
    ['custom-secret-xyz'],
  );
  assert.ok(block);
  assert.match(block, /event: error/);
  assert.doesNotMatch(block, /custom-secret|127\.0\.0\.1|"token"|"upstream"/);

  const chunk = sanitizeOpenAiErrorChunk(
    { choices: [], error: true, token: 'custom-secret-xyz', upstream: 'http://127.0.0.1:4567' },
    ['http://127.0.0.1:4567'],
    ['custom-secret-xyz'],
  );
  assert.deepEqual(Object.keys(chunk), ['error']);
  assert.doesNotMatch(JSON.stringify(chunk), /custom-secret|127\.0\.0\.1|"token"|"upstream"/);
});

test('sanitizeOpenAiErrorChunk 丢弃未知字段并降级无 message 的对象', () => {
  const secrets = ['custom-secret-xyz'];
  const redactions = ['http://127.0.0.1:4567'];
  const nested = sanitizeOpenAiErrorChunk(
    {
      id: 'chunk-1',
      error: {
        type: 'api_error',
        message: 'boom custom-secret-xyz at http://127.0.0.1:4567',
        upstream: 'http://127.0.0.1:4567',
        token: 'custom-secret-xyz',
      },
    },
    redactions,
    secrets,
  );
  assert.deepEqual(Object.keys(nested), ['error']);
  assert.deepEqual(Object.keys(nested.error).sort(), ['message', 'type']);
  assert.doesNotMatch(JSON.stringify(nested), /custom-secret|127\.0\.0\.1|"upstream"|"token"/);

  for (const error of [{ code: 'x' }, ['custom-secret-xyz'], 42]) {
    const chunk = sanitizeOpenAiErrorChunk({ error }, redactions, secrets);
    assert.equal(chunk.error.type, 'api_error');
    assert.equal(chunk.error.message, '上游流式响应返回错误');
    assert.doesNotMatch(JSON.stringify(chunk), /custom-secret|127\.0\.0\.1/);
  }
});

test('sanitizeOpenAiErrorChunk 脱敏对象与字符串错误', () => {
  const redactions = ['http://127.0.0.1:4567/v1/chat/completions', '127.0.0.1:4567'];
  const objectChunk = sanitizeOpenAiErrorChunk(
    {
      error: {
        type: 'upstream_error',
        message:
          'key sk-secret-123456 and custom-secret-xyz at http://127.0.0.1:4567/v1/chat/completions',
      },
    },
    redactions,
    ['custom-secret-xyz'],
  );
  assert.equal(objectChunk.error.type, 'upstream_error');
  assert.doesNotMatch(objectChunk.error.message, /sk-secret|custom-secret-xyz|127\.0\.0\.1/);

  const stringChunk = sanitizeOpenAiErrorChunk(
    { error: 'Bearer abc.def.ghi at http://127.0.0.1:4567' },
    redactions,
  );
  assert.doesNotMatch(stringChunk.error, /abc\.def\.ghi|127\.0\.0\.1/);

  const untouched = { choices: [] };
  assert.equal(sanitizeOpenAiErrorChunk(untouched), untouched);
});

test('sanitizeOpenAiErrorChunk 识别 event: error 帧中的无 error 字段对象', () => {
  const secrets = ['custom-secret-xyz'];
  const redactions = ['http://127.0.0.1:4567'];
  const eventChunk = sanitizeOpenAiErrorChunk(
    {
      message: 'boom custom-secret-xyz at http://127.0.0.1:4567',
      token: 'custom-secret-xyz',
      upstream: 'http://127.0.0.1:4567',
    },
    redactions,
    secrets,
    ' Error ',
  );
  assert.deepEqual(Object.keys(eventChunk), ['error']);
  assert.equal(eventChunk.error.type, 'api_error');
  assert.doesNotMatch(JSON.stringify(eventChunk), /custom-secret|127\.0\.0\.1|"token"|"upstream"/);

  const withCode = sanitizeOpenAiErrorChunk(
    { code: 'rate_limited', message: 'slow down custom-secret-xyz' },
    redactions,
    secrets,
    'error',
  );
  assert.equal(withCode.error.code, 'rate_limited');
  assert.doesNotMatch(withCode.error.message, /custom-secret-xyz/);

  // 没有 event: error 提示时，普通数据块不能被误判为错误。
  const delta = { choices: [{ delta: { content: 'hi' } }], message: 'normal' };
  assert.equal(sanitizeOpenAiErrorChunk(delta), delta);
  const untouchedDelta = sanitizeOpenAiErrorChunk(delta, redactions, secrets, 'message');
  assert.equal(untouchedDelta, delta);

  // event: error 帧里的标量/数组也不能原样带出。
  const scalar = sanitizeOpenAiErrorChunk(
    'Bearer abc.def.ghi custom-secret-xyz',
    redactions,
    secrets,
    'error',
  );
  assert.deepEqual(Object.keys(scalar), ['error']);
  assert.doesNotMatch(JSON.stringify(scalar), /abc\.def\.ghi|custom-secret-xyz/);
  for (const payload of [['custom-secret-xyz'], 42, null, true]) {
    const safe = sanitizeOpenAiErrorChunk(payload, redactions, secrets, 'error');
    assert.equal(safe.error.message, '上游流式响应返回错误');
    assert.doesNotMatch(JSON.stringify(safe), /custom-secret/);
  }
});

test('sanitizeOpenAiErrorChunk 拦截 error 为 null/false/空串且无 choices 的顶层 message', () => {
  const secrets = ['custom-secret-xyz'];
  const redactions = ['http://127.0.0.1:4567'];
  for (const error of [null, false, 0, '']) {
    const chunk = sanitizeOpenAiErrorChunk(
      {
        error,
        message: 'boom custom-secret-xyz at http://127.0.0.1:4567',
        token: 'custom-secret-xyz',
        upstream: 'http://127.0.0.1:4567',
      },
      redactions,
      secrets,
    );
    assert.deepEqual(Object.keys(chunk), ['error']);
    assert.doesNotMatch(JSON.stringify(chunk), /custom-secret|127\.0\.0\.1|"token"|"upstream"/);
  }

  // 正常流式 chunk 上常见的 error:null / error:false 占位不能误判为错误。
  for (const normal of [
    { id: 'x', choices: [{ delta: { content: 'hi' } }], error: null, message: 'meta' },
    { usage: { total_tokens: 3 }, error: null },
    { id: 'x', choices: [], error: false },
  ]) {
    assert.equal(sanitizeOpenAiErrorChunk(normal, redactions, secrets), normal);
  }
});

test('sanitizeOpenAiErrorChunk 不把 error:{} / [] / {code:0} 占位当成错误', () => {
  for (const error of [{}, [], { code: 0 }, { code: '0' }, { message: '' }, { type: '' }]) {
    const chunk = {
      id: 'x',
      choices: [{ delta: { content: 'A' } }],
      error,
    };
    assert.equal(sanitizeOpenAiErrorChunk(chunk), chunk, JSON.stringify(error));
  }
  // 真正有内容的错误对象仍要脱敏。
  const err = sanitizeOpenAiErrorChunk(
    { error: { message: 'boom custom-secret-xyz', token: 'custom-secret-xyz' } },
    [],
    ['custom-secret-xyz'],
  );
  assert.deepEqual(Object.keys(err), ['error']);
  assert.doesNotMatch(JSON.stringify(err), /custom-secret-xyz/);
});

test('sanitizeOpenAiErrorChunk 拦截具名事件下的数组与标量 data', () => {
  const secrets = ['custom-secret-xyz'];
  const redactions = ['http://127.0.0.1:4567'];
  for (const [chunk, event] of [
    [['custom-secret-xyz', 'http://127.0.0.1:4567'], 'message'],
    ['custom-secret-xyz at http://127.0.0.1:4567', ' message '],
    [42, 'message'],
    [null, 'message'],
    [true, 'message'],
  ]) {
    const safe = sanitizeOpenAiErrorChunk(chunk, redactions, secrets, event);
    assert.deepEqual(Object.keys(safe), ['error']);
    assert.equal(safe.error.type, 'api_error');
    assert.equal(safe.error.message, '上游流式响应返回错误');
    assert.doesNotMatch(JSON.stringify(safe), /custom-secret|127\.0\.0\.1/);
  }
  // 无 event 行的 data-only 帧仍按 F-02 纯中继。
  const array = ['custom-secret-xyz'];
  assert.equal(sanitizeOpenAiErrorChunk(array, redactions, secrets), array);
  const scalar = 'keep-alive';
  assert.equal(sanitizeOpenAiErrorChunk(scalar, redactions, secrets), scalar);
});

test('sanitizeOpenAiErrorChunk 空字符串 error 保留顶层 message', () => {
  const chunk = sanitizeOpenAiErrorChunk(
    { error: '', message: 'boom custom-secret-xyz at http://127.0.0.1:4567' },
    ['http://127.0.0.1:4567'],
    ['custom-secret-xyz'],
  );
  assert.deepEqual(Object.keys(chunk), ['error']);
  assert.match(String(chunk.error), /boom/);
  assert.doesNotMatch(String(chunk.error), /custom-secret|127\.0\.0\.1/);
});

test('sanitizeOpenAiErrorChunk 识别顶层 object:"error"', () => {
  const chunk = sanitizeOpenAiErrorChunk(
    {
      object: 'error',
      type: 'BadRequestError',
      code: 400,
      message: 'boom custom-secret-xyz at http://127.0.0.1:4567',
      token: 'custom-secret-xyz',
    },
    ['http://127.0.0.1:4567'],
    ['custom-secret-xyz'],
  );
  assert.deepEqual(Object.keys(chunk), ['error']);
  assert.equal(chunk.error.type, 'BadRequestError');
  assert.equal(chunk.error.code, '400');
  assert.doesNotMatch(JSON.stringify(chunk), /custom-secret|127\.0\.0\.1|"token"/);
});

test('hasMeaningfulUpstreamError 识别非字符串 message，忽略空占位字段', () => {
  assert.equal(hasMeaningfulUpstreamError({ message: { detail: 'boom' } }), true);
  assert.equal(hasMeaningfulUpstreamError({ message: ['boom'] }), true);
  assert.equal(hasMeaningfulUpstreamError({ message: {} }), false);
  assert.equal(hasMeaningfulUpstreamError({ message: [] }), false);
  assert.equal(hasMeaningfulUpstreamError({ code: 0, detail: null }), false);
  assert.equal(hasMeaningfulUpstreamError({ code: 0, detail: {} }), false);
  assert.equal(hasMeaningfulUpstreamError({ code: 0, detail: 'boom' }), true);
  // 未知键里的 0/false 与 null/空容器一样是空占位，不能中断正常流。
  assert.equal(hasMeaningfulUpstreamError({ code: 0, detail: 0 }), false);
  assert.equal(hasMeaningfulUpstreamError({ code: 0, detail: false }), false);
  assert.equal(hasMeaningfulUpstreamError({ code: 0, detail: 1 }), true);
  assert.equal(hasMeaningfulUpstreamError({ code: 0, detail: true }), true);
  assert.equal(hasMeaningfulUpstreamError({ code: 0, detail: [] }), false);
});

/* ------------------------------------------------------------------ */
/* 常规策略（normal）                                                    */
/* ------------------------------------------------------------------ */

function assertNormalCandidatesInboundErrors(aggregate, resources) {
  for (const inbound of ['anthropic', 'openai', 'responses', 'responses-compact']) {
    assert.throws(
      () => normalCandidates(aggregate, resources, '   ', Date.now(), { inbound }),
      (err) =>
        err instanceof HttpError &&
        err.status === 400 &&
        err.message === 'model 必须是非空字符串' &&
        (inbound === 'anthropic' ? !err.extra?.error : err.extra?.error?.param === 'model'),
    );
  }

  assert.throws(
    () => normalCandidates(aggregate, resources, 'missing-model'),
    (err) =>
      err instanceof HttpError &&
      err.status === 404 &&
      /模型「missing-model」不在该聚合的模型池中/.test(err.message) &&
      !Object.hasOwn(err.extra || {}, 'error'),
  );
  assert.throws(
    () =>
      normalCandidates(aggregate, resources, 'missing-model', Date.now(), { inbound: 'openai' }),
    (err) =>
      err instanceof HttpError &&
      err.status === 404 &&
      err.extra?.error?.code === 'model_not_found',
  );
}

function assertNormalCandidatesUnavailable(a, blank, disabled, noKey) {
  // 空 modelIds / 只有空模型资源：都按无匹配返回 404。
  assert.throws(
    () => normalCandidates(aiAggregateConfig([], { strategy: 'normal' }), [a], 'gpt-normal'),
    (err) => err instanceof HttpError && err.status === 404,
  );
  assert.throws(
    () =>
      normalCandidates(
        aiAggregateConfig([blank.id], { strategy: 'normal' }),
        [blank],
        'gpt-normal',
      ),
    (err) => err instanceof HttpError && err.status === 404,
  );

  // 同名资源存在但全部停用 / 无 Key：503，而不是 404。
  const downAggregate = aiAggregateConfig([disabled.id, noKey.id], {
    strategy: 'normal',
    failover: true,
  });
  assert.throws(
    () => normalCandidates(downAggregate, [disabled, noKey], 'gpt-normal'),
    (err) =>
      err instanceof HttpError &&
      err.status === 503 &&
      err.message === '模型「gpt-normal」当前没有可用上游',
  );
}

test('normalizeClientModel 与 normalCandidates：严格模型池、trim、区分大小写', () => {
  assert.equal(normalizeClientModel('  gpt-normal  '), 'gpt-normal');
  assert.equal(normalizeClientModel(''), '');
  assert.equal(normalizeClientModel('   '), '');
  assert.equal(normalizeClientModel(null), '');
  assert.equal(normalizeClientModel(42), '');

  const a = addAiResource({ model: 'gpt-normal' });
  const b = addAiResource({ model: 'gpt-normal' });
  const outside = addAiResource({ model: 'gpt-normal' });
  const caseDiff = addAiResource({ model: 'GPT-NORMAL' });
  const blank = addAiResource({ model: '' });
  const disabled = addAiResource({ model: 'gpt-normal', enabled: false });
  const noKey = addAiResource({ model: 'gpt-normal', key: '' });
  const aggregate = aiAggregateConfig([b.id, a.id, caseDiff.id, blank.id], {
    strategy: 'normal',
    failover: true,
  });
  const resources = [a, b, outside, caseDiff, blank, disabled, noKey];
  assert.equal(isNormalStrategy(aggregate), true);
  assert.equal(
    isNormalStrategy(aiAggregateConfig([a.id], { strategy: 'weighted' })),
    true,
    '旧 weighted 按 §4 派生为 regular',
  );

  assert.deepEqual(
    normalCandidates(aggregate, resources, 'gpt-normal').map((item) => item.id),
    [b.id, a.id],
    '顺序按 modelIds，聚合外的同名资源不参与',
  );
  assert.deepEqual(
    normalCandidates(aggregate, resources, '  gpt-normal  ').map((item) => item.id),
    [b.id, a.id],
    '客户端模型名去首尾空白',
  );
  assert.deepEqual(
    normalCandidates(aggregate, resources, 'GPT-NORMAL').map((item) => item.id),
    [caseDiff.id],
    '大小写完全一致才匹配',
  );
  assert.ok(
    !normalCandidates(aggregate, resources, 'gpt-normal').some((item) => item.id === outside.id),
    '聚合 modelIds 外的资源永远不参与',
  );
  assertNormalCandidatesInboundErrors(aggregate, resources);
  assertNormalCandidatesUnavailable(a, blank, disabled, noKey);
});

test('normal：冷却资源排到同名候选末尾但仍会被尝试', async () => {
  const a = addAiResource({ model: 'cool-model', baseUrl: 'https://a.example.com' });
  const b = addAiResource({ model: 'cool-model', baseUrl: 'https://b.example.com' });
  const aggregate = aiAggregateConfig([a.id, b.id], { strategy: 'normal', failover: true });
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('a.example.com')) {
      return jsonResponse({ error: { message: 'upstream boom' } }, 500);
    }
    return jsonResponse({ type: 'message', content: [] });
  };
  const { resource } = await requestWithFailover(aggregate, {
    body: { model: 'cool-model', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] },
    stream: false,
  });
  assert.equal(resource.id, b.id);
  assert.equal(calls.length, 2, 'A 失败后切到同名 B');

  // A 已进入冷却：目标严格排除，不再出现在候选里。
  const ordered = normalCandidates(aggregate, [a, b], 'cool-model').map((item) => item.id);
  assert.deepEqual(ordered, [b.id]);
});

async function runNormalFailoverSwitchCase(a, b, other, body, calls) {
  calls.length = 0;
  resetAiGatewayState();
  db.exec(
    "UPDATE ai_upstream_keys SET cooldown_until = NULL, failure_count = 0, last_error_code = ''",
  );
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('a.example.com')) {
      return jsonResponse({ error: { message: 'upstream boom' } }, 500);
    }
    return jsonResponse({ type: 'message', content: [] });
  };
  const failoverAggregate = aiAggregateConfig([a.id, b.id, other.id], {
    strategy: 'normal',
    failover: true,
  });
  const switched = await requestWithFailover(failoverAggregate, { body, stream: false });
  assert.equal(switched.resource.id, b.id);
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every((url) => !url.includes('other.example.com')),
    '不会跨模型名回退',
  );

  calls.length = 0;
  resetAiGatewayState();
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonResponse({ error: { message: 'bad params' } }, 400);
  };
  await assert.rejects(
    requestWithFailover(failoverAggregate, { body, stream: false }),
    (err) => err instanceof AiUpstreamError && err.status === 400 && err.retryable === false,
  );
  assert.equal(calls.length, 1, '上游 400 立即返回，不切换同名资源');
}

test('常规模式只调用同名目标，400 不切换，其余失败继续切换', async () => {
  const a = addAiResource({ model: 'same-model', baseUrl: 'https://a.example.com' });
  const b = addAiResource({ model: 'same-model', baseUrl: 'https://b.example.com' });
  const other = addAiResource({ model: 'other-model', baseUrl: 'https://other.example.com' });
  const body = { model: 'same-model', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] };
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonResponse({ type: 'message', content: [] });
  };

  const noFailover = aiAggregateConfig([a.id, b.id, other.id], {
    strategy: 'normal',
    failover: false,
  });
  const ok = await requestWithFailover(noFailover, { body, stream: false });
  assert.equal(ok.resource.id, a.id);
  assert.deepEqual(calls, ['https://a.example.com/v1/messages'], '成功后不再尝试下一个同名目标');

  calls.length = 0;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonResponse({ error: { message: 'upstream boom' } }, 500);
  };
  await assert.rejects(
    requestWithFailover(noFailover, { body, stream: false }),
    (err) => err instanceof AiUpstreamError && err.status === 502,
  );
  assert.deepEqual(
    calls,
    ['https://a.example.com/v1/messages', 'https://b.example.com/v1/messages'],
    '旧 failover=false 已被忽略，仍按目标顺序切换',
  );
  await runNormalFailoverSwitchCase(a, b, other, body, calls);
});

test('目标先按入站过滤端点，再按模式排序尝试', async () => {
  const responsesOnly = addAiResource({
    model: 'endpoint-model',
    baseUrl: 'https://responses.example.com',
    endpoints: [{ type: 'openai-response', path: '/v1/responses', method: 'POST' }],
  });
  const anthropicOnly = addAiResource({
    model: 'endpoint-model',
    baseUrl: 'https://anthropic.example.com',
  });
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return jsonResponse({ type: 'message', content: [] });
  };
  const aggregate = aiAggregateConfig([responsesOnly.id, anthropicOnly.id], {
    strategy: 'normal',
    failover: false,
  });
  const { resource } = await requestWithFailover(aggregate, {
    body: { model: 'endpoint-model', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] },
    stream: false,
    inbound: 'anthropic',
  });
  assert.equal(resource.id, anthropicOnly.id);
  assert.deepEqual(calls, ['https://anthropic.example.com/v1/messages']);

  const unsupported = aiAggregateConfig([responsesOnly.id], {
    strategy: 'normal',
    failover: false,
  });
  await assert.rejects(
    requestWithFailover(unsupported, {
      body: { model: 'endpoint-model', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] },
      stream: false,
      inbound: 'anthropic',
    }),
    (err) =>
      err instanceof HttpError && err.status === 400 && /Anthropic Messages 端点/.test(err.message),
  );
  assert.equal(calls.length, 1, '没有可用端点时不请求上游');
});

test('normal：聚合预算先于候选返回 429，全部模型预算阻断返回 429', async () => {
  setSetting('ai_budget_enforcement', '1');
  const budget = normalizeAiBudget({ enabled: true, dailyTokens: 10 }).value;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({ type: 'message', content: [] });
  };

  const a = addAiResource({ model: 'budget-normal' });
  const b = addAiResource({ model: 'budget-normal' });
  const aggregate = aiAggregateConfig([a.id, b.id], {
    strategy: 'normal',
    failover: true,
    budget,
  });
  recordAiUsage({
    aggregate,
    resource: a,
    usage: { inputTokens: 10, outputTokens: 0 },
  });
  await assert.rejects(
    requestWithFailover(aggregate, {
      body: { model: 'budget-normal' },
      stream: false,
    }),
    (err) => err instanceof HttpError && err.status === 429,
  );
  assert.equal(calls, 0, '聚合预算阻断时不请求上游');

  // 1a：资源级预算停止执行；同名资源仍会请求上游。
  const c = addAiResource({ model: 'budget-model-normal', budget });
  const d = addAiResource({ model: 'budget-model-normal', budget });
  const modelAggregate = aiAggregateConfig([c.id, d.id], {
    strategy: 'normal',
    failover: true,
  });
  for (const resource of [c, d]) {
    recordAiUsage({
      aggregate: modelAggregate,
      resource,
      usage: { inputTokens: 10, outputTokens: 0 },
    });
  }
  const out = await requestWithFailover(modelAggregate, {
    body: { model: 'budget-model-normal' },
    stream: false,
  });
  assert.ok([c.id, d.id].includes(out.resource.id));
  assert.equal(calls, 1, '资源级预算不再拦截');
});

test('normal：同名资源所有上游 Key 冷却时返回 503', async () => {
  resetUpstreamKeyState();
  const a = addAiResource({ model: 'key-cool-model', key: '' });
  const other = addAiResource({ model: 'other-key-model' });
  createUpstreamKey(a.id, { name: '备用', key: 'sk-extra-normal-0001', weight: 10 });
  const keys = selectUpstreamKeys(findResourceById(a.id));
  assert.equal(keys.length, 1);
  markUpstreamKeyFailure(a.id, keys[0], 500);
  const aggregate = aiAggregateConfig([a.id, other.id], {
    strategy: 'normal',
    failover: true,
  });
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return jsonResponse({ type: 'message', content: [] });
  };
  try {
    await assert.rejects(
      requestWithFailover(aggregate, {
        body: { model: 'key-cool-model' },
        stream: false,
      }),
      (err) =>
        err instanceof AiUpstreamError &&
        err.status === 503 &&
        err.message === '模型「key-cool-model」当前没有可用上游',
    );
    assert.equal(calls, 0);
  } finally {
    resetUpstreamKeyState();
  }
});

test('isNormalStrategy 按派生 mode 判定：旧 normal 与 weighted 都是 regular', () => {
  const a = addAiResource();
  assert.equal(isNormalStrategy(aiAggregateConfig([a.id], { strategy: 'normal' })), true);
  assert.equal(isNormalStrategy(aiAggregateConfig([a.id], { strategy: 'weighted' })), true);
  assert.equal(isNormalStrategy(aiAggregateConfig([a.id], { strategy: 'first' })), false);
  assert.equal(
    isNormalStrategy({ config: { mode: 'regular', targets: [] } }),
    true,
    '新 config 直接读 mode',
  );
  assert.equal(isNormalStrategy({ config: { mode: 'primary_backup', targets: [] } }), false);
});

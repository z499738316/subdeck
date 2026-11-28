import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-endpoint-test-'));
process.env.DATA_DIR = dataDir;

const {
  gatewayModelList,
  requestWithFailover,
  resetAiGatewayState,
  selectUpstreamEndpoint,
  testAiUpstream,
} = await import('../src/modules/ai-gateway/service.js');
const { normalizeAggregateInput, insertAggregate } = await import('../src/aggregates.js');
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

function addAiResource({
  protocol = 'anthropic',
  key = 'test-key',
  baseUrl = 'https://1.1.1.1',
  endpoints,
  model,
  auth,
} = {}) {
  counter += 1;
  return insertResource({
    slug: `ai-endpoint-${counter}`,
    name: `AI Endpoint ${counter}`,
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
      protocol,
      ...(endpoints ? { endpoints } : {}),
      baseUrl,
      model: model || `model-${counter}`,
      auth: auth || (protocol === 'openai' ? 'bearer' : 'x-api-key'),
      allowPrivate: false,
      thinkingPolicy: 'auto',
    },
  });
}

function addAiAggregate(modelIds, config = {}) {
  const normalized = normalizeAggregateInput({
    name: 'AI 端点网关',
    slug: `ai-endpoint-gateway-${counter}`,
    kind: 'ai',
    config: { modelIds, strategy: 'first', failover: true, ...config },
  });
  assert.deepEqual(normalized.errors, []);
  return insertAggregate(normalized.value);
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('selectUpstreamEndpoint 按入站接口选择直通或可转换端点', () => {
  const endpoints = [
    { type: 'anthropic', path: '/v1/messages', method: 'POST' },
    { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    { type: 'openai-response', path: '/v1/responses', method: 'POST' },
    { type: 'openai-response-compact', path: '/v1/responses/compact', method: 'POST' },
  ];
  const all = { endpoints };
  assert.deepEqual(selectUpstreamEndpoint(all, 'anthropic'), {
    endpoint: endpoints[0],
    wire: 'anthropic',
  });
  assert.deepEqual(selectUpstreamEndpoint(all, 'openai'), {
    endpoint: endpoints[1],
    wire: 'openai',
  });
  assert.deepEqual(selectUpstreamEndpoint(all, 'responses'), {
    endpoint: endpoints[2],
    wire: 'openai',
  });
  assert.deepEqual(selectUpstreamEndpoint(all, 'responses-compact'), {
    endpoint: endpoints[3],
    wire: 'openai',
  });

  const anthropicOnly = { endpoints: [endpoints[0]] };
  assert.equal(selectUpstreamEndpoint(anthropicOnly, 'openai').wire, 'anthropic');
  assert.equal(selectUpstreamEndpoint(anthropicOnly, 'responses'), null);
  assert.equal(selectUpstreamEndpoint(anthropicOnly, 'responses-compact'), null);

  const openaiOnly = { endpoints: [endpoints[1]] };
  assert.equal(selectUpstreamEndpoint(openaiOnly, 'anthropic').wire, 'openai');
  assert.equal(selectUpstreamEndpoint(openaiOnly, 'responses'), null);

  const responsesOnly = { endpoints: [endpoints[2]] };
  assert.equal(selectUpstreamEndpoint(responsesOnly, 'anthropic'), null);
  assert.equal(selectUpstreamEndpoint(responsesOnly, 'openai'), null);
  assert.equal(
    selectUpstreamEndpoint(responsesOnly, 'responses').endpoint.type,
    'openai-response'
  );
});

test('selectUpstreamEndpoint 对老资源按 protocol 派生默认端点', () => {
  assert.equal(
    selectUpstreamEndpoint({ protocol: 'anthropic' }, 'anthropic').endpoint.path,
    '/v1/messages'
  );
  assert.equal(
    selectUpstreamEndpoint({ protocol: 'openai' }, 'openai').endpoint.path,
    '/v1/chat/completions'
  );
  assert.equal(selectUpstreamEndpoint({ protocol: 'anthropic' }, 'openai').wire, 'anthropic');
  assert.equal(selectUpstreamEndpoint({ protocol: 'openai' }, 'responses'), null);
});

test('selectUpstreamEndpoint 支持自定义端点类型', () => {
  const customAnthropic = {
    endpoints: [{ type: 'deepseek', path: 'anthropic/v1/messages', method: 'POST' }],
  };
  assert.deepEqual(selectUpstreamEndpoint(customAnthropic, 'anthropic'), {
    endpoint: customAnthropic.endpoints[0],
    wire: 'anthropic',
  });
  // 没有原生 OpenAI 端点时，自定义 Anthropic 端点可做协议转换。
  assert.equal(selectUpstreamEndpoint(customAnthropic, 'openai').wire, 'anthropic');
  assert.equal(selectUpstreamEndpoint(customAnthropic, 'responses'), null);

  const customOpenAi = {
    endpoints: [{ type: 'openrouter', path: '/v1/chat/completions', method: 'POST' }],
  };
  assert.deepEqual(selectUpstreamEndpoint(customOpenAi, 'openai'), {
    endpoint: customOpenAi.endpoints[0],
    wire: 'openai',
  });
  assert.equal(selectUpstreamEndpoint(customOpenAi, 'anthropic').wire, 'openai');
  assert.equal(selectUpstreamEndpoint(customOpenAi, 'responses'), null);

  const customResponses = {
    endpoints: [{ type: 'router-responses', path: '/v1/responses', method: 'POST' }],
  };
  assert.equal(
    selectUpstreamEndpoint(customResponses, 'responses').endpoint.type,
    'router-responses'
  );
  assert.equal(selectUpstreamEndpoint(customResponses, 'openai'), null);
});

test('requestWithFailover 使用自定义 Anthropic 端点并自动选择鉴权头', async () => {
  const resource = addAiResource({
    auth: 'auto',
    endpoints: [{ type: 'deepseek', path: 'anthropic/v1/messages', method: 'POST' }],
  });
  const aggregate = addAiAggregate([resource.id]);
  let requestedUrl = '';
  let headers = null;
  globalThis.fetch = async (url, init) => {
    requestedUrl = String(url);
    headers = init.headers;
    return jsonResponse({
      id: 'msg_custom',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'pong' }],
    });
  };

  const result = await requestWithFailover(aggregate, {
    body: { max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] },
    stream: false,
    inbound: 'anthropic',
  });
  assert.equal(requestedUrl, 'https://1.1.1.1/anthropic/v1/messages');
  assert.equal(headers['x-api-key'], 'test-key');
  assert.equal(headers.authorization, undefined);
  assert.equal(result.endpoint.type, 'deepseek');
  assert.equal(result.wire, 'anthropic');
});

test('requestWithFailover 使用自定义 OpenAI 端点走 Chat Completions 直通', async () => {
  const resource = addAiResource({
    auth: 'auto',
    endpoints: [{ type: 'openrouter', path: '/v1/chat/completions', method: 'POST' }],
  });
  const aggregate = addAiAggregate([resource.id]);
  let requestedUrl = '';
  let headers = null;
  globalThis.fetch = async (url, init) => {
    requestedUrl = String(url);
    headers = init.headers;
    return jsonResponse({
      id: 'chatcmpl-custom',
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: 'pong' } }],
    });
  };

  const result = await requestWithFailover(aggregate, {
    body: { messages: [{ role: 'user', content: 'ping' }] },
    stream: false,
    inbound: 'openai',
  });
  assert.equal(requestedUrl, 'https://1.1.1.1/v1/chat/completions');
  assert.equal(headers.authorization, 'Bearer test-key');
  assert.equal(headers['x-api-key'], undefined);
  assert.equal(result.endpoint.type, 'openrouter');
  assert.equal(result.wire, 'openai');
});

test('requestWithFailover 按端点路径直通 Responses 请求并透传端点类型', async () => {
  const resource = addAiResource({
    protocol: 'openai',
    baseUrl: 'https://1.1.1.1/v1',
    endpoints: [{ type: 'openai-response', path: '/v1/responses', method: 'POST' }],
  });
  const aggregate = addAiAggregate([resource.id]);
  let requestedUrl = '';
  let requestedBody = null;
  let seen = null;
  globalThis.fetch = async (url, init) => {
    requestedUrl = String(url);
    requestedBody = JSON.parse(init.body);
    return jsonResponse({
      id: 'resp_1',
      object: 'response',
      status: 'completed',
      output: [],
    });
  };

  const result = await requestWithFailover(aggregate, {
    body: { model: resource.ai.model, input: 'hello' },
    stream: false,
    inbound: 'responses',
    onUpstream: (info) => {
      seen = info;
    },
  });
  assert.equal(requestedUrl, 'https://1.1.1.1/v1/responses');
  assert.equal(requestedBody.model, resource.ai.model);
  assert.equal(requestedBody.input, 'hello');
  assert.equal(result.endpoint.type, 'openai-response');
  assert.equal(result.wire, 'openai');
  assert.equal(seen.endpointType, 'openai-response');
});

test('requestWithFailover 对未配置对应端点的模型返回明确 400', async () => {
  const anthropicOnly = addAiResource({
    protocol: 'anthropic',
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
  });
  const aggregate = addAiAggregate([anthropicOnly.id]);
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('不应发起请求');
  };

  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: { input: 'hello' },
        stream: false,
        inbound: 'responses',
      }),
    (err) =>
      err instanceof HttpError &&
      err.status === 400 &&
      /未配置 OpenAI Responses 端点/.test(err.message)
  );

  await assert.rejects(
    () =>
      requestWithFailover(aggregate, {
        body: { input: 'hello' },
        stream: false,
        inbound: 'responses-compact',
      }),
    (err) =>
      err instanceof HttpError && err.status === 400 && /Responses Compact/.test(err.message)
  );
  assert.equal(calls, 0);
});

test('gatewayModelList 合并同名模型的 supported_endpoint_types', () => {
  const anthropic = addAiResource({
    model: 'shared-model',
    endpoints: [
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ],
  });
  const responses = addAiResource({
    model: 'shared-model',
    protocol: 'openai',
    endpoints: [{ type: 'openai-response', path: '/v1/responses', method: 'POST' }],
  });
  const aggregate = addAiAggregate([anthropic.id, responses.id]);
  const list = gatewayModelList(aggregate);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'shared-model');
  assert.deepEqual(list[0].supported_endpoint_types, [
    'anthropic',
    'openai',
    'openai-response',
  ]);
});

test('gatewayModelList 暴露自定义端点类型', () => {
  const custom = addAiResource({
    model: 'custom-model',
    endpoints: [
      { type: 'deepseek', path: 'anthropic/v1/messages', method: 'POST' },
      { type: 'openrouter', path: '/v1/chat/completions', method: 'POST' },
    ],
  });
  const aggregate = addAiAggregate([custom.id]);
  const list = gatewayModelList(aggregate);
  assert.deepEqual(list[0].supported_endpoint_types, ['deepseek', 'openrouter']);
});

test('auth=auto 按端点协议自动选择鉴权头', async () => {
  const resource = addAiResource({
    baseUrl: 'https://1.1.1.1',
    auth: 'auto',
    endpoints: [
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ],
  });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    if (String(url).endsWith('/v1/messages')) {
      return jsonResponse({
        id: 'msg_auto',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'pong' }],
      });
    }
    return jsonResponse({
      id: 'chatcmpl-auto',
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: 'pong' } }],
    });
  };

  const result = await testAiUpstream({ resource, ai: resource.ai });
  assert.equal(result.ok, true);
  assert.equal(calls.length, 2);

  // Anthropic 端点用 x-api-key，OpenAI 端点用 Authorization: Bearer。
  assert.equal(calls[0].headers['x-api-key'], 'test-key');
  assert.equal(calls[0].headers.authorization, undefined);
  assert.equal(calls[1].headers.authorization, 'Bearer test-key');
  assert.equal(calls[1].headers['x-api-key'], undefined);
});

test('auth=none 不向上游发送鉴权头', async () => {
  const resource = addAiResource({
    key: '',
    baseUrl: 'https://1.1.1.1',
    auth: 'none',
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
  });
  let headers = null;
  globalThis.fetch = async (url, init) => {
    headers = init.headers;
    return jsonResponse({
      id: 'msg_no_auth',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'pong' }],
    });
  };

  const result = await testAiUpstream({ resource, ai: resource.ai });
  assert.equal(result.ok, true);
  assert.equal(headers['x-api-key'], undefined);
  assert.equal(headers.authorization, undefined);
});

test('旧鉴权值 / 未知值 / 缺失进入网关时按端点协议选择，不做显式覆盖', async () => {
  const resource = addAiResource({
    baseUrl: 'https://1.1.1.1',
    auth: 'auto',
    endpoints: [
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ],
  });

  const legacyValues = ['x-api-key', 'bearer', '', '   ', 'foo', 'None', undefined];
  for (const legacy of legacyValues) {
    const calls = [];
    globalThis.fetch = async (url, init) => {
      const wire = String(url).endsWith('/v1/messages') ? 'anthropic' : 'openai';
      calls.push({ wire, headers: init.headers });
      return wire === 'anthropic'
        ? jsonResponse({
            id: 'msg_legacy',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'text', text: 'pong' }],
          })
        : jsonResponse({
            id: 'chatcmpl-legacy',
            object: 'chat.completion',
            choices: [{ index: 0, message: { role: 'assistant', content: 'pong' } }],
          });
    };

    const ai = { ...resource.ai };
    if (legacy === undefined) delete ai.auth;
    else ai.auth = legacy;

    const result = await testAiUpstream({ resource, ai });
    assert.equal(result.ok, true, `auth=${JSON.stringify(legacy)}`);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].headers['x-api-key'], 'test-key', `auth=${JSON.stringify(legacy)}`);
    assert.equal(calls[0].headers.authorization, undefined);
    assert.equal(calls[1].headers.authorization, 'Bearer test-key', `auth=${JSON.stringify(legacy)}`);
    assert.equal(calls[1].headers['x-api-key'], undefined);
  }
});

test('库中残留旧鉴权方式时，网关按实际端点选择鉴权头', async () => {
  const resource = addAiResource({
    baseUrl: 'https://1.1.1.1',
    auth: 'auto',
    endpoints: [
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ],
  });
  // 模拟 1.27 及更早版本直接落库的旧值。
  db.prepare('UPDATE resources SET ai_auth = ? WHERE id = ?').run('bearer', resource.id);
  const aggregate = addAiAggregate([resource.id], { failover: false });

  const calls = [];
  globalThis.fetch = async (url, init) => {
    const wire = String(url).endsWith('/v1/messages') ? 'anthropic' : 'openai';
    calls.push({ wire, headers: init.headers });
    return wire === 'anthropic'
      ? jsonResponse({
          id: 'msg_old_auth',
          type: 'message',
          role: 'assistant',
          content: [{ type: 'text', text: 'pong' }],
        })
      : jsonResponse({
          id: 'chatcmpl-old-auth',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: 'pong' } }],
        });
  };

  await requestWithFailover(aggregate, {
    body: { max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] },
    stream: false,
    inbound: 'anthropic',
  });
  await requestWithFailover(aggregate, {
    body: { messages: [{ role: 'user', content: 'ping' }] },
    stream: false,
    inbound: 'openai',
  });

  assert.equal(calls.length, 2);
  assert.equal(calls[0].headers['x-api-key'], 'test-key');
  assert.equal(calls[0].headers.authorization, undefined);
  assert.equal(calls[1].headers.authorization, 'Bearer test-key');
  assert.equal(calls[1].headers['x-api-key'], undefined);
});

test('auth=none 即使库中存有 Key 也不发送任何鉴权头（聚合调用）', async () => {
  const resource = addAiResource({
    key: 'stored-but-unused',
    baseUrl: 'https://1.1.1.1',
    auth: 'none',
    endpoints: [{ type: 'anthropic', path: '/v1/messages', method: 'POST' }],
  });
  const aggregate = addAiAggregate([resource.id], { failover: false });
  let headers = null;
  globalThis.fetch = async (url, init) => {
    headers = init.headers;
    return jsonResponse({
      id: 'msg_none_with_key',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'pong' }],
    });
  };

  await requestWithFailover(aggregate, {
    body: { max_tokens: 16, messages: [{ role: 'user', content: 'ping' }] },
    stream: false,
    inbound: 'anthropic',
  });
  assert.equal(headers['x-api-key'], undefined);
  assert.equal(headers.authorization, undefined);
});

test('testAiUpstream 逐个测试全部端点并返回每项结果', async () => {
  const resource = addAiResource({
    baseUrl: 'https://1.1.1.1',
    endpoints: [
      { type: 'anthropic', path: '/anthropic/v1/messages', method: 'POST' },
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ],
  });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    if (String(url).endsWith('/anthropic/v1/messages')) {
      return jsonResponse({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        content: [{ type: 'text', text: 'pong' }],
      });
    }
    return jsonResponse({
      id: 'chatcmpl-1',
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: 'pong' } }],
    });
  };

  const result = await testAiUpstream({ resource, ai: resource.ai });
  assert.equal(result.ok, true);
  assert.equal(result.results.length, 2);
  assert.deepEqual(
    result.results.map((item) => item.type),
    ['anthropic', 'openai']
  );
  assert.equal(result.results[0].status, 200);
  assert.equal(result.results[1].status, 200);
  assert.deepEqual(
    calls.map((item) => item.url),
    [
      'https://1.1.1.1/anthropic/v1/messages',
      'https://1.1.1.1/v1/chat/completions',
    ]
  );
  assert.equal(calls[0].body.messages[0].content, 'ping');
  assert.equal(calls[1].body.messages[0].content, 'ping');
});

test('testAiUpstream 某个端点失败时指出端点并保持错误脱敏', async () => {
  const resource = addAiResource({
    baseUrl: 'https://1.1.1.1',
    key: 'sk-endpoint-secret',
    endpoints: [
      { type: 'anthropic', path: '/v1/messages', method: 'POST' },
      { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
    ],
  });
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/v1/chat/completions')) {
      return jsonResponse({ error: { message: 'bad key sk-endpoint-secret' } }, 401);
    }
    return jsonResponse({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'pong' }],
    });
  };

  await assert.rejects(
    () => testAiUpstream({ resource, ai: resource.ai }),
    (err) => {
      assert.ok(err instanceof HttpError);
      assert.match(err.message, /OpenAI Chat Completions/);
      assert.match(err.message, /bad key/);
      assert.doesNotMatch(err.message, /sk-endpoint-secret/);
      return true;
    }
  );
});

test('testAiUpstream 按自定义端点语义测试连接', async () => {
  const resource = addAiResource({
    auth: 'auto',
    endpoints: [{ type: 'deepseek', path: 'anthropic/v1/messages', method: 'POST' }],
  });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return jsonResponse({
      id: 'msg_custom_test',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'pong' }],
    });
  };

  const result = await testAiUpstream({ resource, ai: resource.ai });
  assert.equal(result.ok, true);
  assert.equal(result.results[0].type, 'deepseek');
  assert.equal(result.results[0].status, 200);
  assert.equal(calls[0].url, 'https://1.1.1.1/anthropic/v1/messages');
  assert.equal(calls[0].headers['x-api-key'], 'test-key');
  assert.equal(calls[0].body.messages[0].content, 'ping');
});

test('testAiUpstream 对无法判断协议的自定义端点给出明确错误', async () => {
  const resource = addAiResource({
    endpoints: [{ type: 'gemini', path: '/v1beta/models/gemini:generateContent', method: 'POST' }],
  });
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('不应发起请求');
  };

  await assert.rejects(
    () => testAiUpstream({ resource, ai: resource.ai }),
    (err) =>
      err instanceof HttpError &&
      err.status === 400 &&
      /无法判断协议/.test(err.message) &&
      /gemini/.test(err.message)
  );
  assert.equal(calls, 0);
});

test('行端点为空：网关/端点匹配按有效类型默认端点', async () => {
  const { aiModelRows } = await import('../src/shared/ai/models.js');
  const { findEndpointByTypes } = await import('../src/modules/ai-gateway/routing/candidates.js');
  const ai = {
    modelType: 'chat',
    protocol: 'openai',
    models: [
      { model: 'chat-up', mappings: ['chat'], enabled: true, type: 'chat', endpoints: [] },
      { model: 'emb-up', mappings: ['emb'], enabled: true, type: 'embedding', endpoints: [] },
    ],
  };
  const rows = aiModelRows(ai);
  assert.equal(rows[0].endpoints.length, 0);
  assert.equal(selectUpstreamEndpoint(ai, 'openai', rows[0]).endpoint.path, '/v1/chat/completions');
  assert.equal(findEndpointByTypes(ai, ['embeddings'], rows[1]).path, '/v1/embeddings');
});

test('testAiUpstream 在端点为空的 embedding 行使用类型默认端点', async () => {
  const resource = addAiResource({ baseUrl: 'https://1.1.1.1', endpoints: [] });
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    return jsonResponse({ data: [{ embedding: [0.1, 0.2] }] });
  };

  const result = await testAiUpstream({
    resource,
    ai: { ...resource.ai, modelType: 'embedding', endpoints: [] },
  });
  assert.equal(result.ok, true);
  assert.equal(result.protocol, 'embeddings');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith('/v1/embeddings'));
  assert.equal(calls[0].headers.authorization, 'Bearer test-key');
});

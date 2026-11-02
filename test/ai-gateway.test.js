import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-gateway-test-'));
process.env.DATA_DIR = dataDir;

const {
  AiUpstreamError,
  orderCandidates,
  requestWithFailover,
  resetAiGatewayState,
  sanitizeUpstreamError,
  testAiUpstream,
} = await import('../src/ai-gateway.js');
const { normalizeAggregateInput, insertAggregate } = await import('../src/aggregates.js');
const { db, findResourceById, insertResource } = await import('../src/db.js');
const { encryptSecret } = await import('../src/crypto.js');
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

function addAiResource({ protocol = 'anthropic', key = 'test-key', enabled = true } = {}) {
  counter += 1;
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
      baseUrl: 'https://1.1.1.1',
      model: `model-${counter}`,
      auth: protocol === 'openai' ? 'bearer' : 'x-api-key',
      allowPrivate: false,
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
      strategy: 'round_robin',
      failover: true,
      ...config,
    },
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

test('orderCandidates 过滤停用与未配置密钥的资源，并支持轮询与随机', () => {
  const a = addAiResource();
  const b = addAiResource();
  const disabled = addAiResource({ enabled: false });
  const noKey = addAiResource({ key: '' });
  const aggregate = { id: 999, config: { strategy: 'round_robin' } };
  const resources = [a, b, disabled, noKey];

  const first = orderCandidates(aggregate, resources).map((item) => item.id);
  const second = orderCandidates(aggregate, resources).map((item) => item.id);
  assert.deepEqual(first, [a.id, b.id]);
  assert.deepEqual(second, [b.id, a.id]);
  assert.ok(!first.includes(disabled.id));
  assert.ok(!first.includes(noKey.id));

  resetAiGatewayState();
  const random = orderCandidates(
    { id: 1000, config: { strategy: 'random' } },
    resources
  ).map((item) => item.id);
  assert.equal(random.length, 2);
  assert.deepEqual(new Set(random), new Set([a.id, b.id]));

  assert.throws(
    () => orderCandidates({ id: 1001, config: {} }, [disabled]),
    (err) => err instanceof HttpError && err.status === 503
  );
  assert.throws(
    () => orderCandidates({ id: 1002, config: {} }, [noKey]),
    (err) => err instanceof HttpError && err.status === 503 && /API Key/.test(err.message)
  );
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
    return jsonResponse(
      { error: { message: 'invalid key sk-secret-key-123456' } },
      401
    );
  };

  await assert.rejects(
    () => requestWithFailover(aggregate, {
      body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
      stream: false,
    }),
    (err) => {
      assert.ok(err instanceof AiUpstreamError);
      assert.equal(err.status, 502);
      assert.match(err.message, /上游返回 401/);
      assert.doesNotMatch(err.message, /sk-secret-key-123456/);
      return true;
    }
  );
  assert.equal(calls, 1);
});

test('requestWithFailover 在全部失败时保留最后一个错误状态', async () => {
  const first = addAiResource({ key: 'key-a' });
  const second = addAiResource({ key: 'key-b' });
  const aggregate = addAiAggregate([first.id, second.id]);
  globalThis.fetch = async () => jsonResponse({ error: 'rate limited' }, 429);
  await assert.rejects(
    () => requestWithFailover(aggregate, {
      body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
      stream: false,
    }),
    (err) => err instanceof AiUpstreamError && err.status === 429
  );
});

test('testAiUpstream 使用已保存的密钥并校验响应格式', async () => {
  const resource = findResourceById(addAiResource({ key: 'stored-key' }).id);
  let authHeader = '';
  globalThis.fetch = async (url, init) => {
    authHeader = init.headers['x-api-key'];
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

  globalThis.fetch = async () => jsonResponse({ unexpected: true });
  await assert.rejects(
    () => testAiUpstream({ resource, ai: resource.ai }),
    (err) => err instanceof HttpError && err.status === 502
  );
});

test('sanitizeUpstreamError 移除密钥与 Bearer token', () => {
  const text = sanitizeUpstreamError(
    'Authorization: Bearer abc.def.ghi api_key="sk-abcdef123456" sk-ant-api03-secret',
    ['sk-ant-api03-secret']
  );
  assert.doesNotMatch(text, /abc\.def\.ghi/);
  assert.doesNotMatch(text, /sk-abcdef123456/);
  assert.doesNotMatch(text, /sk-ant-api03-secret/);
  assert.match(text, /\[redacted\]/);
});

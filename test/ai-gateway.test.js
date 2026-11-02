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
  sanitizeOpenAiErrorChunk,
  sanitizeSseErrorBlock,
  sanitizeUpstreamError,
  sendAnthropicError,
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

function addAiResource({
  protocol = 'anthropic',
  key = 'test-key',
  enabled = true,
  baseUrl = 'https://1.1.1.1',
  allowPrivate = false,
} = {}) {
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
      baseUrl,
      model: `model-${counter}`,
      auth: protocol === 'openai' ? 'bearer' : 'x-api-key',
      allowPrivate,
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

test('sanitizeUpstreamError 按长度优先移除上游地址、host 与端口', () => {
  const baseUrl = 'http://127.0.0.1:4567';
  const text = sanitizeUpstreamError(
    `failed ${baseUrl}/v1/messages api_key="sk-secret-123456" Authorization: Bearer tok.abc`,
    ['sk-secret-123456'],
    [baseUrl, '127.0.0.1:4567', '127.0.0.1']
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
    candidates
  );
  assert.doesNotMatch(hostPort, /example\.com/i);
  assert.equal(hostPort, 'dial tcp [redacted-upstream]: connect failed');

  const mixedCase = sanitizeUpstreamError(
    'Error at Api.Example.Com/v1/messages',
    [],
    candidates
  );
  assert.doesNotMatch(mixedCase, /example\.com/i);
  assert.equal(mixedCase, 'Error at [redacted-upstream]/v1/messages');

  const upperUrl = sanitizeUpstreamError(
    'POST HTTPS://API.EXAMPLE.COM/V1/MESSAGES failed',
    [],
    ['https://api.example.com/v1/messages']
  );
  assert.doesNotMatch(upperUrl, /example\.com/i);
  assert.equal(upperUrl, 'POST [redacted-upstream] failed');
});

test('sanitizeUpstreamError 极短主机名按主机名标签边界匹配', () => {
  assert.equal(
    sanitizeUpstreamError('failure in main ai chain', [], ['ai']),
    'failure in main [redacted-upstream] chain'
  );
});

test('sanitizeUpstreamError 保留 IPv6 脱敏与先脱敏后截断的顺序', () => {
  const ipv6 = sanitizeUpstreamError(
    '源地址 [::1]:9 指向本地网络，已阻止',
    [],
    ['http://[::1]:9', '[::1]:9', '[::1]', '::1']
  );
  assert.doesNotMatch(ipv6, /::1/);
  assert.equal(ipv6, '源地址 [redacted-upstream] 指向本地网络，已阻止');

  const prefix = 'x'.repeat(295);
  const truncated = sanitizeUpstreamError(`${prefix}127.0.0.1 rest`, [], ['127.0.0.1']);
  assert.doesNotMatch(truncated, /127\.0\.0/);
  assert.ok(truncated.endsWith('…'));
});

test('sanitizeUpstreamError 密钥替换保持区分大小写', () => {
  const text = sanitizeUpstreamError(
    'TopSecretValue and TOPSECRETVALUE',
    ['TopSecretValue']
  );
  assert.equal(text, '[redacted] and TOPSECRETVALUE');
});

test('requestWithFailover 脱敏 SSRF 阻止消息中的上游主机且不发起请求', async () => {
  const blocked = addAiResource({
    key: 'key-blocked',
    baseUrl: 'http://127.0.0.1:9',
    allowPrivate: false,
  });
  const aggregate = addAiAggregate([blocked.id], { failover: false });

  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    throw new Error('不应该发起请求');
  };

  await assert.rejects(
    () => requestWithFailover(aggregate, {
      body: { model: 'x', messages: [{ role: 'user', content: 'hi' }] },
      stream: false,
    }),
    (err) => {
      assert.ok(err instanceof AiUpstreamError);
      assert.equal(err.status, 502);
      assert.doesNotMatch(err.message, /127\.0\.0\.1/);
      assert.match(err.message, /已阻止/);
      return true;
    }
  );
  assert.equal(calls, 0);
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

test('sanitizeSseErrorBlock 脱敏流式 error 事件中的密钥与上游地址', () => {
  const block = 'event: error\ndata: {"type":"error","error":{"type":"api_error","message":"upstream sk-instream-secret-9a7b6c5d and custom-secret-xyz at http://127.0.0.1:4567/v1/messages?token=sk-instream-secret-9a7b6c5d"}}';
  const out = sanitizeSseErrorBlock(block, [
    'http://127.0.0.1:4567/v1/messages',
    '127.0.0.1:4567',
    '127.0.0.1',
  ], ['custom-secret-xyz']);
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
    ['custom-secret-xyz']
  );
  const payload = JSON.parse(fallback.split('data: ')[1]);
  assert.equal(payload.type, 'error');
  assert.equal(payload.error.message, '上游流式响应返回错误');
  assert.doesNotMatch(fallback, /custom-secret-xyz|127\.0\.0\.1/);
});

test('sanitizeOpenAiErrorChunk 脱敏对象与字符串错误', () => {
  const redactions = ['http://127.0.0.1:4567/v1/chat/completions', '127.0.0.1:4567'];
  const objectChunk = sanitizeOpenAiErrorChunk({
    error: { type: 'upstream_error', message: 'key sk-secret-123456 and custom-secret-xyz at http://127.0.0.1:4567/v1/chat/completions' },
  }, redactions, ['custom-secret-xyz']);
  assert.equal(objectChunk.error.type, 'upstream_error');
  assert.doesNotMatch(objectChunk.error.message, /sk-secret|custom-secret-xyz|127\.0\.0\.1/);

  const stringChunk = sanitizeOpenAiErrorChunk(
    { error: 'Bearer abc.def.ghi at http://127.0.0.1:4567' },
    redactions
  );
  assert.doesNotMatch(stringChunk.error, /abc\.def\.ghi|127\.0\.0\.1/);

  const untouched = { choices: [] };
  assert.equal(sanitizeOpenAiErrorChunk(untouched), untouched);
});

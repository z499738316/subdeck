import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, test } from 'node:test';

/*
 * AC-07：密钥观测回调抛错不能影响网关响应与状态码。
 * 三个入口各 1 例：对话 failover、非对话 embeddings、count_tokens。
 * 用 createAbortTracker({ onUpstreamKey }) 注入抛错回调，和正常回调对比响应。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-t22-observer-'));
process.env.DATA_DIR = dataDir;

const { db, insertResource } = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');
const { createAbortTracker, runWithAbortTracker } =
  await import('../src/modules/ai-gateway/abort-tracker.js');
const {
  handleCountTokensRequest,
  requestNonChatWithFailover,
  requestWithFailover,
  resetAiGatewayState,
} = await import('../src/modules/ai-gateway/service.js');

const originalFetch = globalThis.fetch;
let resourceSeq = 0;

after(() => {
  globalThis.fetch = originalFetch;
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  resetAiGatewayState();
});

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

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

function addAiResource({ modelType, protocol = 'anthropic', endpoints } = {}) {
  resourceSeq += 1;
  return insertResource({
    slug: `t22-observer-ai-${resourceSeq}`,
    name: `T22 Observer AI ${resourceSeq}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    aiKeyCipher: encryptSecret(`t22-observer-key-${resourceSeq}`),
    ai: {
      protocol,
      ...(endpoints ? { endpoints } : {}),
      ...(modelType ? { modelType } : {}),
      baseUrl: 'http://127.0.0.1:1',
      model: `t22-observer-model-${resourceSeq}`,
      models: [
        {
          model: `t22-observer-model-${resourceSeq}`,
          mappings: [`t22-observer-model-${resourceSeq}`, 'client-model'],
          type: modelType || 'chat',
        },
      ],
      auth: protocol === 'openai' ? 'bearer' : 'x-api-key',
      allowPrivate: true,
    },
  });
}

function aiAggregate(modelIds, config = {}) {
  return {
    id: 960000 + resourceSeq,
    name: 'T22 Observer 聚合',
    slug: `t22-observer-agg-${resourceSeq}`,
    kind: 'ai',
    enabled: true,
    config: { modelIds, strategy: 'first', failover: false, ...config },
  };
}

function throwingTracker() {
  return createAbortTracker({
    onUpstreamKey: () => {
      throw new Error('observer boom');
    },
  });
}

async function runChat(tracker, aggregate) {
  return runWithAbortTracker(tracker, () =>
    requestWithFailover(aggregate, {
      body: {
        model: 'client-model',
        max_tokens: 16,
        messages: [{ role: 'user', content: 'hi' }],
      },
      stream: false,
      clientHeaders: {},
    }),
  );
}

async function runEmbeddings(tracker, aggregate) {
  return runWithAbortTracker(tracker, () =>
    requestNonChatWithFailover(aggregate, {
      model: '',
      modelTypes: ['embedding'],
      endpointType: 'embeddings',
      entryLabel: '向量',
      body: { input: 'hello' },
      contentType: 'application/json',
    }),
  );
}

async function runCountTokens(tracker, aggregate) {
  const res = mockResponse();
  await runWithAbortTracker(tracker, () =>
    handleCountTokensRequest({
      res,
      aggregate,
      body: { model: 'client-model', messages: [{ role: 'user', content: 'hi' }] },
      clientHeaders: {},
      onUpstream: () => {},
      onUsage: () => {},
    }),
  );
  return res;
}

test('AC-07 对话入口：观测回调抛错不影响响应、状态码与上游次数', async () => {
  const resource = addAiResource();
  const aggregate = aiAggregate([resource.id]);
  globalThis.fetch = async () =>
    jsonResponse({
      id: 'msg_t22',
      type: 'message',
      role: 'assistant',
      content: [{ type: 'text', text: 'pong' }],
      stop_reason: 'end_turn',
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  const normalTracker = createAbortTracker();
  const throwing = throwingTracker();
  const normal = await runChat(normalTracker, aggregate);
  const failedObserver = await runChat(throwing, aggregate);
  assert.equal(failedObserver.response.status, normal.response.status);
  assert.equal(await failedObserver.response.text(), await normal.response.text());
  assert.equal(normalTracker.snapshot().attempts, 1);
  assert.equal(throwing.snapshot().attempts, 1, '回调抛错不得阻止尝试计数');
});

test('AC-07 非对话入口：观测回调抛错不影响响应、状态码与上游次数', async () => {
  const resource = addAiResource({
    protocol: 'openai',
    modelType: 'embedding',
    endpoints: [{ type: 'embeddings', path: '/v1/embeddings', method: 'POST' }],
  });
  const aggregate = aiAggregate([resource.id], { scene: 'embedding' });
  globalThis.fetch = async () => jsonResponse({ data: [], usage: { prompt_tokens: 2 } });
  const normalTracker = createAbortTracker();
  const throwing = throwingTracker();
  const normal = await runEmbeddings(normalTracker, aggregate);
  const failedObserver = await runEmbeddings(throwing, aggregate);
  assert.equal(failedObserver.response.status, normal.response.status);
  assert.equal(JSON.stringify(failedObserver.result), JSON.stringify(normal.result));
  assert.equal(normalTracker.snapshot().attempts, 1);
  assert.equal(throwing.snapshot().attempts, 1);
});

test('AC-07 count_tokens：观测回调抛错不影响响应、状态码与上游次数', async () => {
  const resource = addAiResource();
  const aggregate = aiAggregate([resource.id]);
  globalThis.fetch = async () => jsonResponse({ input_tokens: 7 });
  const normalTracker = createAbortTracker();
  const throwing = throwingTracker();
  const normal = await runCountTokens(normalTracker, aggregate);
  const failedObserver = await runCountTokens(throwing, aggregate);
  assert.equal(failedObserver.statusCode, normal.statusCode);
  assert.equal(failedObserver.body, normal.body);
  assert.equal(normalTracker.snapshot().attempts, 1);
  assert.equal(throwing.snapshot().attempts, 1);
});

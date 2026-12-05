import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { headersOnlyRequest } from './helpers/b4-raw-http.js';
import {
  closeB5a,
  createB5aApp,
  createLoopbackFetch,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.js';

function startUpstream(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })),
  );
}

function sendJson(res, status, body, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': payload.length,
    ...headers,
  });
  res.end(payload);
}

function seedNonchat(db, key, port) {
  const seedType = (slug, type, endpointType) => {
    const resourceId = seedAiResource(db, {
      slug,
      model: `${type}-model`,
      mappings: [`${type}-model`],
      type,
      protocol: 'openai',
      endpoints: [{ name: type, type: endpointType, path: `/v1/${endpointType}`, method: 'POST' }],
      baseUrl: `http://127.0.0.1:${port}`,
    });
    seedUpstreamKey(db, key, resourceId, { key: `sk-${type}` });
    return resourceId;
  };
  const embedding = seedType('embed-res', 'embedding', 'embeddings');
  const rerank = seedType('rerank-res', 'rerank', 'jina-rerank');
  const moderation = seedType('mod-res', 'moderation', 'moderation');
  seedAiAggregate(db, {
    slug: 'nonchat-agg',
    token: 'nonchat-token',
    targets: [
      {
        resourceId: embedding,
        model: 'embedding-model',
        type: 'embedding',
        priority: 10,
        weight: 10,
      },
      { resourceId: rerank, model: 'rerank-model', type: 'rerank', priority: 10, weight: 10 },
      {
        resourceId: moderation,
        model: 'moderation-model',
        type: 'moderation',
        priority: 10,
        weight: 10,
      },
    ],
  });
}

async function setup(t) {
  let status = 200;
  let payload = {
    object: 'list',
    data: [{ object: 'embedding', index: 0, embedding: [0.1] }],
    usage: { prompt_tokens: 3 },
  };
  let delay = 0;
  const upstream = await startUpstream((req, res) => {
    req.resume();
    setTimeout(() => {
      if (status >= 400)
        return sendJson(
          res,
          status,
          { error: { message: 'upstream' } },
          status === 429 ? { 'retry-after': '5' } : {},
        );
      sendJson(res, status, payload);
    }, delay);
  });
  const loopback = createLoopbackFetch((url, init) => globalThis.fetch(url, init));
  const context = await createB5aApp({
    fetchImpl: loopback.fetchImpl,
    seed: ({ db, key }) => seedNonchat(db, key, upstream.port),
  });
  t.after(async () => {
    upstream.server.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.server.close(resolve));
  });
  return {
    context,
    loopback,
    setMode(next, body, nextDelay = 0) {
      status = next;
      payload = body || payload;
      delay = nextDelay;
    },
  };
}

const AUTH = { 'x-api-key': 'nonchat-token' };

test('B5a-AC-04：embeddings/rerank/moderations JSON 透传、大小上限与错误映射', async (t) => {
  const env = await setup(t);
  const post = (path, body) =>
    env.context.app.inject({
      method: 'POST',
      url: `/cc/nonchat-agg${path}`,
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });

  const embeddings = await post('/v1/embeddings', { model: 'embedding-model', input: 'hi' });
  assert.equal(embeddings.statusCode, 200, embeddings.payload);
  assert.equal(JSON.parse(embeddings.payload).data[0].index, 0);
  assert.equal(embeddings.headers['content-type'], 'application/json; charset=utf-8');
  assert.equal(embeddings.headers['cache-control'], 'no-store');

  env.setMode(200, { results: [{ index: 0, relevance_score: 0.9 }] });
  const rerank = await post('/v1/rerank', { model: 'rerank-model', query: 'q', documents: ['a'] });
  assert.equal(rerank.statusCode, 200, rerank.payload);
  env.setMode(200, { results: [{ flagged: false }] });
  const moderation = await post('/v1/moderations', { model: 'moderation-model', input: 'x' });
  assert.equal(moderation.statusCode, 200, moderation.payload);
});

test('B5a-AC-04：非对话上游错误映射与 405/非法 JSON/32MB', async (t) => {
  const env = await setup(t);
  const post = (path, body) =>
    env.context.app.inject({
      method: 'POST',
      url: `/cc/nonchat-agg${path}`,
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });
  const resetCooldowns = () => {
    env.context.db.prepare('UPDATE ai_upstream_keys SET cooldown_until = NULL').run();
    env.context.app.services.b5a.runtime.state.reset();
  };
  resetCooldowns();
  env.setMode(400);
  const bad = await post('/v1/embeddings', { model: 'embedding-model', input: 'x' });
  assert.equal(bad.statusCode, 400);
  assert.equal(JSON.parse(bad.payload).error.type, 'invalid_request_error');
  resetCooldowns();
  env.setMode(408);
  const timeout = await post('/v1/embeddings', { model: 'embedding-model', input: 'x' });
  assert.equal(timeout.statusCode, 504);
  resetCooldowns();
  env.setMode(500);
  const server = await post('/v1/embeddings', { model: 'embedding-model', input: 'x' });
  assert.equal(server.statusCode, 502);
  resetCooldowns();
  env.setMode(429);
  const limited = await post('/v1/embeddings', { model: 'embedding-model', input: 'x' });
  assert.equal(limited.statusCode, 429);
  assert.equal(limited.headers['retry-after'], '5');

  resetCooldowns();
  env.setMode(200, { ok: true });
  const wrongMethod = await env.context.app.inject({
    method: 'GET',
    url: '/cc/nonchat-agg/v1/embeddings',
    headers: AUTH,
  });
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, 'POST, OPTIONS');
  const invalid = await env.context.app.inject({
    method: 'POST',
    url: '/cc/nonchat-agg/v1/embeddings',
    headers: { ...AUTH, 'content-type': 'application/json' },
    payload: '{',
  });
  assert.equal(invalid.statusCode, 400);
  const base = await env.context.listen();
  const port = Number(new URL(base).port);
  const tooLarge = await headersOnlyRequest(port, {
    path: '/cc/nonchat-agg/v1/embeddings',
    headers: { ...AUTH, 'content-type': 'application/json' },
    declaredLength: 32 * 1024 * 1024 + 1,
  });
  assert.equal(tooLarge.status, 413);
});

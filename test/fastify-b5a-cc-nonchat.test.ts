import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { headersOnlyRequest } from './helpers/b4-raw-http.ts';
import {
  closeB5a,
  createB5aApp,
  createLoopbackFetch,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';
import type { RuntimeServices } from '../src/composition/runtime-services.js';

type CreateB5aAppSeam = (options?: B5aOptions) => Promise<Context>;
type B5aContext = Awaited<ReturnType<typeof createB5aApp>>;
type InjectResult = {
  statusCode: number;
  payload: string;
  headers: Record<string, string>;
};
type InjectOptions = {
  method: string;
  url: string;
  payload?: string;
  headers?: Record<string, string>;
};
type AppWithInject = B5aContext['app'] & {
  inject: (options: InjectOptions) => Promise<InjectResult>;
};
type Context = Omit<B5aContext, 'app'> & { app: AppWithInject };

// 批次 10j：app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}
type UpstreamHandler = (req: IncomingMessage, res: ServerResponse) => void;
type B5aSeedEnv = { db: B5aContext['db']; key: B5aContext['key'] };
type B5aOptions = {
  withAdmin?: boolean;
  fetchImpl?: typeof fetch;
  seed?: (env: B5aSeedEnv) => void;
};
type EndpointSeed = { name: string; type: string; path: string; method: string };
type SeedResourceOptions = {
  slug?: string;
  model?: string;
  mappings?: string[];
  type?: string;
  protocol?: string;
  endpoints?: EndpointSeed[];
  baseUrl?: string;
};
type SeedUpstreamKeyOptions = { key?: string };
type TargetSeed = {
  resourceId: number;
  model: string;
  type: string;
  mapping: string;
  priority: number;
  weight: number;
};
type SeedAggregateOptions = {
  slug?: string;
  token?: string;
  targets?: TargetSeed[];
};

function startUpstream(handler: UpstreamHandler) {
  const server = http.createServer(handler);
  return new Promise<{ server: http.Server; port: number }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    ),
  );
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers = {}) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': payload.length,
    ...headers,
  });
  res.end(payload);
}

function seedNonchat(db: B5aContext['db'], key: B5aContext['key'], port: number) {
  const seedType = (slug: string, type: string, endpointType: string) => {
    const resourceId = seedAiResource(db, {
      slug,
      model: `${type}-model`,
      mappings: [`${type}-model`],
      type,
      protocol: 'openai',
      endpoints: [{ name: type, type: endpointType, path: `/v1/${endpointType}`, method: 'POST' }],
      baseUrl: `http://127.0.0.1:${port}`,
    } as SeedResourceOptions);
    assert.ok(key, 'secret.key 未生成');
    seedUpstreamKey(db, key, resourceId, { key: `sk-${type}` } as SeedUpstreamKeyOptions);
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
        mapping: 'embedding-model',
        priority: 10,
        weight: 10,
      },
      {
        resourceId: rerank,
        model: 'rerank-model',
        mapping: 'rerank-model',
        type: 'rerank',
        priority: 10,
        weight: 10,
      },
      {
        resourceId: moderation,
        model: 'moderation-model',
        type: 'moderation',
        mapping: 'moderation-model',
        priority: 10,
        weight: 10,
      },
    ],
  } as SeedAggregateOptions);
}

async function setup(t: TestContext) {
  let status = 200;
  let payload: Record<string, unknown> = {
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
  const context = await (createB5aApp as CreateB5aAppSeam)({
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
    setMode(next: number, body?: Record<string, unknown>, nextDelay = 0) {
      status = next;
      payload = body || payload;
      delay = nextDelay;
    },
  };
}

const AUTH = { 'x-api-key': 'nonchat-token' };

test('B5a-AC-04：embeddings/rerank/moderations JSON 透传、大小上限与错误映射', async (t) => {
  const env = await setup(t);
  const post = (path: string, body: unknown) =>
    env.context.app.inject({
      method: 'POST',
      url: `/ai/nonchat-agg${path}`,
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
  const post = (path: string, body: unknown) =>
    env.context.app.inject({
      method: 'POST',
      url: `/ai/nonchat-agg${path}`,
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });
  const resetCooldowns = () => {
    env.context.db.prepare('UPDATE ai_upstream_keys SET cooldown_until = NULL').run();
    requireServices(env.context).b5a.runtime.state.reset();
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
    url: '/ai/nonchat-agg/v1/embeddings',
    headers: AUTH,
  });
  assert.equal(wrongMethod.statusCode, 405);
  assert.equal(wrongMethod.headers.allow, 'POST, OPTIONS');
  const invalid = await env.context.app.inject({
    method: 'POST',
    url: '/ai/nonchat-agg/v1/embeddings',
    headers: { ...AUTH, 'content-type': 'application/json' },
    payload: '{',
  });
  assert.equal(invalid.statusCode, 400);
  const base = await env.context.listen();
  const port = Number(new URL(base).port);
  const tooLarge = await headersOnlyRequest(port, {
    path: '/ai/nonchat-agg/v1/embeddings',
    headers: { ...AUTH, 'content-type': 'application/json' },
    declaredLength: 32 * 1024 * 1024 + 1,
  });
  assert.equal(tooLarge.status, 413);
});

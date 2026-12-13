import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import {
  deriveVideoSigningKey,
  decodeVideoId,
} from '../src/modules/ai-gateway/providers/video-signing.js';
import { streamUpstreamBinary } from '../src/modules/ai-gateway/providers/nonchat-io.js';
import {
  closeB5a,
  createB5aApp,
  createLoopbackFetch,
  seedAiAggregate,
  seedAiResource,
  seedUpstreamKey,
} from './helpers/b5a-app.ts';

type CreateB5aAppSeam = (options?: B5aOptions) => Promise<Context>;
type B5aContext = Awaited<ReturnType<typeof createB5aApp>>;
type InjectResult = {
  statusCode: number;
  payload: string;
  rawPayload: Buffer;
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
type UpstreamHandler = (req: IncomingMessage, res: ServerResponse) => void;
type B5aSeedEnv = { db: B5aContext['db']; key: B5aContext['key'] };
type B5aOptions = {
  withSecretKey?: boolean;
  fetchImpl?: typeof fetch;
  crypto?: unknown;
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
  priority: number;
  weight: number;
};
type SeedAggregateOptions = {
  slug?: string;
  token?: string;
  targets?: TargetSeed[];
};
type StreamOptions = { maxBytes?: number; fallbackContentType?: string };
type ChunkStream = AsyncGenerator<Buffer, void, unknown> & { cancel?: () => Promise<void> };
type CallRecord = { method: string; url: string };

// 批次 10j：单值查询必有结果；缺失即失败（与直接解引用等价的显式守卫）。
function requireRow(db: B5aContext['db'], sql: string) {
  const row = db.prepare(sql).get();
  assert.ok(row, `查询无结果：${sql}`);
  return row;
}

function startUpstream(handler: UpstreamHandler) {
  const server = http.createServer(handler);
  return new Promise<{ server: http.Server; port: number }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    ),
  );
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': payload.length });
  res.end(payload);
}

function seedMedia(db: B5aContext['db'], key: B5aContext['key'], port: number) {
  const imageId = seedAiResource(db, {
    slug: 'image-res',
    model: 'image-up',
    mappings: ['image-model'],
    type: 'image',
    protocol: 'openai',
    endpoints: [
      { name: 'image', type: 'image-generation', path: '/v1/images/generations', method: 'POST' },
    ],
    baseUrl: `http://127.0.0.1:${port}`,
  } as SeedResourceOptions);
  assert.ok(key, 'secret.key 未生成');
  seedUpstreamKey(db, key, imageId, { key: 'sk-image' } as SeedUpstreamKeyOptions);
  const videoId = seedAiResource(db, {
    slug: 'video-res',
    model: 'video-up',
    mappings: ['video-model'],
    type: 'video',
    protocol: 'openai',
    endpoints: [{ name: 'video', type: 'openai-video', path: '/v1/videos', method: 'POST' }],
    baseUrl: `http://127.0.0.1:${port}`,
  } as SeedResourceOptions);
  assert.ok(key, 'secret.key 未生成');
  seedUpstreamKey(db, key, videoId, { key: 'sk-video' } as SeedUpstreamKeyOptions);
  seedAiAggregate(db, {
    slug: 'media-agg',
    token: 'media-token',
    targets: [
      { resourceId: imageId, model: 'image-up', type: 'image', priority: 10, weight: 10 },
      { resourceId: videoId, model: 'video-up', type: 'video', priority: 10, weight: 10 },
    ],
  } as SeedAggregateOptions);
}

async function setup(t: TestContext) {
  const calls: CallRecord[] = [];
  const contentBytes = Buffer.from('fake-mp4-content');
  let contentDeclared: number | null = null;
  const upstream = await startUpstream((req, res) => {
    assert.ok(req.url, '缺少请求 url');
    assert.ok(req.method, '缺少请求 method');
    calls.push({ method: req.method, url: req.url });
    if (req.url.startsWith('/v1/images/generations')) {
      req.resume();
      req.on('end', () => {
        sendJson(res, 200, {
          created: 1,
          data: Array.from({ length: 2 }, (_, index) => ({
            url: `https://img.example/${index}.png`,
          })),
        });
      });
      return;
    }
    if (req.url.endsWith('/content')) {
      res.writeHead(200, {
        'content-type': 'video/mp4',
        'content-length': contentDeclared ?? contentBytes.length,
      });
      return res.end(contentDeclared ? Buffer.alloc(0) : contentBytes);
    }
    if (req.method === 'POST' && req.url === '/v1/videos') {
      req.resume();
      return sendJson(res, 200, {
        id: 'up-video-1',
        status: 'succeeded',
        url: 'https://up.example/video/1',
        content_url: 'https://up.example/video/1/content',
      });
    }
    sendJson(res, 200, {
      id: 'up-video-1',
      status: 'succeeded',
      video_url: 'https://up.example/video/1',
    });
  });
  const loopback = createLoopbackFetch((url, init) => globalThis.fetch(url, init));
  const context = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: loopback.fetchImpl,
    seed: ({ db, key }) => seedMedia(db, key, upstream.port),
  });
  t.after(async () => {
    upstream.server.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.server.close(resolve));
  });
  return {
    context,
    calls,
    contentBytes,
    setContentDeclared: (value: number) => (contentDeclared = value),
  };
}

const AUTH = { 'x-api-key': 'media-token' };

test('B5a-AC-06：图像生成 data.length 优先、11 张 400 且 0 上游', async (t) => {
  const env = await setup(t);
  const post = (body: unknown) =>
    env.context.app.inject({
      method: 'POST',
      url: '/ai/media-agg/v1/images/generations',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });
  const eleven = await post({ model: 'image-model', prompt: 'x', n: 11 });
  assert.equal(eleven.statusCode, 400);
  assert.equal(env.calls.length, 0);
  const ten = await post({ model: 'image-model', prompt: 'x', n: 10 });
  assert.equal(ten.statusCode, 200, ten.payload);
  assert.equal(JSON.parse(ten.payload).data.length, 2);
  const wrongMethod = await env.context.app.inject({
    method: 'GET',
    url: '/ai/media-agg/v1/images/generations',
    headers: AUTH,
  });
  assert.equal(wrongMethod.statusCode, 405);
});

test('B5a-AC-06：视频创建签名/URL 改写、查询/下载 GET-only、篡改 404、512MB 拒绝', async (t) => {
  const env = await setup(t);
  const created = await env.context.app.inject({
    method: 'POST',
    url: '/ai/media-agg/v1/videos',
    headers: { ...AUTH, 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'video-model', prompt: 'x', seconds: 4 }),
  });
  assert.equal(created.statusCode, 200, created.payload);
  const payload = JSON.parse(created.payload);
  assert.match(payload.id, /^sdv1\./);
  const expectedUrl = `/ai/media-agg/v1/videos/${payload.id}/content`;
  assert.equal(payload.url, expectedUrl);
  assert.equal(payload.content_url, expectedUrl);
  assert.ok(env.context.key, 'secret.key 未生成');
  const decoded = decodeVideoId(payload.id, deriveVideoSigningKey(env.context.key));
  assert.ok(decoded, '视频 id 解码失败');
  assert.equal(decoded.u, 'up-video-1');

  const query = await env.context.app.inject({
    method: 'GET',
    url: `/ai/media-agg/v1/videos/${encodeURIComponent(payload.id)}`,
    headers: AUTH,
  });
  assert.equal(query.statusCode, 200, query.payload);
  assert.equal(JSON.parse(query.payload).id, payload.id);
  const head = await env.context.app.inject({
    method: 'HEAD',
    url: `/ai/media-agg/v1/videos/${encodeURIComponent(payload.id)}`,
    headers: AUTH,
  });
  assert.equal(head.statusCode, 405);
  assert.equal(head.headers.allow, 'GET, OPTIONS');
  const tampered = await env.context.app.inject({
    method: 'GET',
    url: `/ai/media-agg/v1/videos/${encodeURIComponent(payload.id.slice(0, -2))}xx`,
    headers: AUTH,
  });
  assert.equal(tampered.statusCode, 404);

  const content = await env.context.app.inject({
    method: 'GET',
    url: `/ai/media-agg/v1/videos/${encodeURIComponent(payload.id)}/content`,
    headers: AUTH,
  });
  assert.equal(content.statusCode, 200);
  assert.equal(content.headers['content-type'], 'video/mp4');
  assert.equal(content.headers['cache-control'], 'no-store');
  assert.equal(Number(content.headers['content-length']), env.contentBytes.length);
  assert.deepEqual(content.rawPayload, env.contentBytes);

  env.setContentDeclared(512 * 1024 * 1024 + 1);
  const tooLarge = await env.context.app.inject({
    method: 'GET',
    url: `/ai/media-agg/v1/videos/${encodeURIComponent(payload.id)}/content`,
    headers: AUTH,
  });
  assert.equal(tooLarge.statusCode, 502);
});

test('B5a-AC-06：视频 content 背压等待可被 close 中断（真实端口）', async () => {
  let cancelled = false;
  let handlerSettled = false;
  async function* chunks() {
    for (let index = 0; index < 512; index += 1) {
      yield Buffer.alloc(128 * 1024, 0x61);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  const body: ChunkStream = chunks();
  body.cancel = async () => {
    cancelled = true;
  };
  const upstreamResponse = {
    status: 200,
    headers: { get: (name: string) => (name === 'content-type' ? 'video/mp4' : null) },
    body,
  };
  let resolveHandler: (value?: unknown) => void = () => {};
  const handlerDone = new Promise((resolve) => (resolveHandler = resolve));
  const server = http.createServer(async (req, res) => {
    try {
      await streamUpstreamBinary(upstreamResponse, res, {
        maxBytes: 64 * 1024 * 1024,
      } as StreamOptions);
      handlerSettled = true;
    } finally {
      resolveHandler();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve as () => void));
  const { port } = server.address() as AddressInfo;
  try {
    await new Promise<void>((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/content' }, (res) => {
        res.pause();
        setTimeout(() => {
          req.destroy();
          setTimeout(resolve, 50);
        }, 150);
      });
      req.on('error', (err: NodeJS.ErrnoException) => {
        if (err.code !== 'ECONNRESET') reject(err);
        else resolve();
      });
    });
    const settled = await Promise.race([
      handlerDone.then(() => true),
      new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
    ]);
    assert.equal(settled, true, '客户端 close 后写循环必须收尾，不能挂起');
    assert.equal(handlerSettled, true);
    assert.equal(cancelled, true, '上游 body 应被 cancel');
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('B5a-AC-06：缺 secret.key 创建视频返回固定 503，不签发 sdv1', async (t) => {
  const upstream = await startUpstream((req, res) => {
    req.resume();
    sendJson(res, 200, { id: 'up-video-1', status: 'succeeded' });
  });
  const loopback = createLoopbackFetch((url, init) => globalThis.fetch(url, init));
  const context = await (createB5aApp as CreateB5aAppSeam)({
    withSecretKey: false,
    fetchImpl: loopback.fetchImpl,
    // 上游密钥解密独立于视频签名：注入固定明文，确保请求能到达上游。
    crypto: { decryptSecret: () => 'sk-video' },
    seed: ({ db }) => {
      const resourceId = seedAiResource(db, {
        slug: 'video-res',
        model: 'video-up',
        mappings: ['video-model'],
        type: 'video',
        protocol: 'openai',
        endpoints: [{ name: 'video', type: 'openai-video', path: '/v1/videos', method: 'POST' }],
        baseUrl: `http://127.0.0.1:${upstream.port}`,
      } as SeedResourceOptions);
      const keyResult = db
        .prepare(
          `INSERT INTO ai_upstream_keys
             (resource_id,name,key_cipher,key_prefix,enabled,weight,sort,created_at)
           VALUES (?,?,?,?,?,?,?,?)`,
        )
        .run(resourceId, 'k1', 'stub-cipher', 'sk-test', 1, 10, 0, new Date().toISOString());
      assert.ok(Number(keyResult.lastInsertRowid) > 0);
      seedAiAggregate(db, {
        slug: 'video-agg',
        token: 'video-token',
        targets: [{ resourceId, model: 'video-up', type: 'video', priority: 10, weight: 10 }],
      } as SeedAggregateOptions);
    },
  });
  t.after(async () => {
    upstream.server.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.server.close(resolve));
  });
  const response = await context.app.inject({
    method: 'POST',
    url: '/ai/video-agg/v1/videos',
    headers: { 'x-api-key': 'video-token', 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'video-model', prompt: 'x', seconds: 4 }),
  });
  assert.equal(response.statusCode, 503);
  const body = JSON.parse(response.payload);
  assert.equal(body.error.type, 'server_error');
  assert.match(body.error.message, /视频签名不可用/);
  assert.doesNotMatch(response.payload, /secret\.key|sdv1\./);
  assert.equal(Number(requireRow(context.db, 'SELECT COUNT(*) AS n FROM ai_usage_counters').n), 0);
});

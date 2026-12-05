import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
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
} from './helpers/b5a-app.js';

function startUpstream(handler) {
  const server = http.createServer(handler);
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port })),
  );
}

function sendJson(res, status, body) {
  const payload = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': payload.length });
  res.end(payload);
}

function seedMedia(db, key, port) {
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
  });
  seedUpstreamKey(db, key, imageId, { key: 'sk-image' });
  const videoId = seedAiResource(db, {
    slug: 'video-res',
    model: 'video-up',
    mappings: ['video-model'],
    type: 'video',
    protocol: 'openai',
    endpoints: [{ name: 'video', type: 'openai-video', path: '/v1/videos', method: 'POST' }],
    baseUrl: `http://127.0.0.1:${port}`,
  });
  seedUpstreamKey(db, key, videoId, { key: 'sk-video' });
  seedAiAggregate(db, {
    slug: 'media-agg',
    token: 'media-token',
    targets: [
      { resourceId: imageId, model: 'image-up', type: 'image', priority: 10, weight: 10 },
      { resourceId: videoId, model: 'video-up', type: 'video', priority: 10, weight: 10 },
    ],
  });
}

async function setup(t) {
  const calls = [];
  const contentBytes = Buffer.from('fake-mp4-content');
  let contentDeclared = null;
  const upstream = await startUpstream((req, res) => {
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
  const context = await createB5aApp({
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
    setContentDeclared: (value) => (contentDeclared = value),
  };
}

const AUTH = { 'x-api-key': 'media-token' };

test('B5a-AC-06：图像生成 data.length 优先、11 张 400 且 0 上游', async (t) => {
  const env = await setup(t);
  const post = (body) =>
    env.context.app.inject({
      method: 'POST',
      url: '/cc/media-agg/v1/images/generations',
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
    url: '/cc/media-agg/v1/images/generations',
    headers: AUTH,
  });
  assert.equal(wrongMethod.statusCode, 405);
});

test('B5a-AC-06：视频创建签名/URL 改写、查询/下载 GET-only、篡改 404、512MB 拒绝', async (t) => {
  const env = await setup(t);
  const created = await env.context.app.inject({
    method: 'POST',
    url: '/cc/media-agg/v1/videos',
    headers: { ...AUTH, 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'video-model', prompt: 'x', seconds: 4 }),
  });
  assert.equal(created.statusCode, 200, created.payload);
  const payload = JSON.parse(created.payload);
  assert.match(payload.id, /^sdv1\./);
  const expectedUrl = `/cc/media-agg/v1/videos/${payload.id}/content`;
  assert.equal(payload.url, expectedUrl);
  assert.equal(payload.content_url, expectedUrl);
  const decoded = decodeVideoId(payload.id, deriveVideoSigningKey(env.context.key));
  assert.equal(decoded.u, 'up-video-1');

  const query = await env.context.app.inject({
    method: 'GET',
    url: `/cc/media-agg/v1/videos/${encodeURIComponent(payload.id)}`,
    headers: AUTH,
  });
  assert.equal(query.statusCode, 200, query.payload);
  assert.equal(JSON.parse(query.payload).id, payload.id);
  const head = await env.context.app.inject({
    method: 'HEAD',
    url: `/cc/media-agg/v1/videos/${encodeURIComponent(payload.id)}`,
    headers: AUTH,
  });
  assert.equal(head.statusCode, 405);
  assert.equal(head.headers.allow, 'GET, OPTIONS');
  const tampered = await env.context.app.inject({
    method: 'GET',
    url: `/cc/media-agg/v1/videos/${encodeURIComponent(payload.id.slice(0, -2))}xx`,
    headers: AUTH,
  });
  assert.equal(tampered.statusCode, 404);

  const content = await env.context.app.inject({
    method: 'GET',
    url: `/cc/media-agg/v1/videos/${encodeURIComponent(payload.id)}/content`,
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
    url: `/cc/media-agg/v1/videos/${encodeURIComponent(payload.id)}/content`,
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
  const body = chunks();
  body.cancel = async () => {
    cancelled = true;
  };
  const upstreamResponse = {
    status: 200,
    headers: { get: (name) => (name === 'content-type' ? 'video/mp4' : null) },
    body,
  };
  let resolveHandler = null;
  const handlerDone = new Promise((resolve) => (resolveHandler = resolve));
  const server = http.createServer(async (req, res) => {
    try {
      await streamUpstreamBinary(upstreamResponse, res, { maxBytes: 64 * 1024 * 1024 });
      handlerSettled = true;
    } finally {
      resolveHandler();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    await new Promise((resolve, reject) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/content' }, (res) => {
        res.pause();
        setTimeout(() => {
          req.destroy();
          setTimeout(resolve, 50);
        }, 150);
      });
      req.on('error', (err) => {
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
  const context = await createB5aApp({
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
      });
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
      });
    },
  });
  t.after(async () => {
    upstream.server.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.server.close(resolve));
  });
  const response = await context.app.inject({
    method: 'POST',
    url: '/cc/video-agg/v1/videos',
    headers: { 'x-api-key': 'video-token', 'content-type': 'application/json' },
    payload: JSON.stringify({ model: 'video-model', prompt: 'x', seconds: 4 }),
  });
  assert.equal(response.statusCode, 503);
  const body = JSON.parse(response.payload);
  assert.equal(body.error.type, 'server_error');
  assert.match(body.error.message, /视频签名不可用/);
  assert.doesNotMatch(response.payload, /secret\.key|sdv1\./);
  assert.equal(
    Number(context.db.prepare('SELECT COUNT(*) AS n FROM ai_usage_counters').get().n),
    0,
  );
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-video-'));
process.env.DATA_DIR = dataDir;

const {
  AiUpstreamError,
  MAX_VIDEO_CONTENT_BYTES,
  decodeVideoId,
  handleVideoContentRequest,
  handleVideoCreateRequest,
  handleVideoQueryRequest,
  resetAiGatewayState,
  signVideoId,
  verifyVideoId,
} = await import('../src/ai-gateway.js');
const { db, insertResource } = await import('../src/db.js');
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
function addVideoResource() {
  counter += 1;
  return insertResource({
    slug: `video-${counter}`,
    name: `视频 ${counter}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    aiKeyCipher: encryptSecret('video-upstream-key'),
    ai: {
      protocol: 'openai',
      modelType: 'video',
      endpoints: [{ type: 'openai-video', path: '/v1/videos', method: 'POST' }],
      baseUrl: 'https://1.1.1.1',
      model: 'sora',
      auth: 'auto',
      allowPrivate: false,
      capabilities: ['text', 'video_out'],
      typeConfig: {},
      limits: {},
    },
  });
}

function aggregate(resources, slug = 'video-gw') {
  return {
    id: 700 + counter,
    name: '视频聚合',
    slug,
    kind: 'ai',
    enabled: true,
    config: {
      modelIds: resources.map((item) => item.id),
      strategy: 'first',
      failover: true,
      scene: 'video',
    },
  };
}

function fakeRes() {
  return {
    status: 0,
    headers: null,
    chunks: [],
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    end(chunk = '') {
      if (chunk) this.chunks.push(Buffer.from(chunk));
      this.ended = true;
    },
    write(chunk) {
      this.chunks.push(Buffer.from(chunk));
      return true;
    },
    on() {},
    once() {},
    destroy() {
      this.destroyed = true;
    },
    writableEnded: false,
  };
}

function stubFetch(handler) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    return handler({ url: String(url), init });
  };
  return calls;
}

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('视频创建：id 改为 sdv1 签名串，url/content_url/video_url 全部改写', async () => {
  const resource = addVideoResource();
  const agg = aggregate([resource]);
  const calls = stubFetch(() =>
    jsonResponse({
      id: 'upstream-video-1',
      object: 'video',
      status: 'queued',
      url: 'https://upstream.example/files/1.mp4',
      content_url: 'https://upstream.example/content/1',
      video_url: 'https://upstream.example/video/1',
      seconds: 5,
    })
  );
  const usage = [];
  const res = fakeRes();
  await handleVideoCreateRequest({
    res,
    aggregate: agg,
    body: { model: 'sora', prompt: '海边日落', seconds: 5 },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].url, 'https://1.1.1.1/v1/videos');
  const payload = JSON.parse(Buffer.concat(res.chunks).toString('utf8'));
  assert.match(payload.id, /^sdv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/);
  const decoded = decodeVideoId(payload.id);
  assert.equal(decoded.r, resource.id);
  assert.equal(decoded.u, 'upstream-video-1');
  for (const key of ['url', 'content_url', 'video_url']) {
    assert.equal(payload[key], `/cc/video-gw/v1/videos/${payload.id}/content`);
  }
  assert.equal(usage[0].detail.units.video_seconds, 5);
  assert.equal(usage[0].record, false);
});

test('视频查询：GET 上游 /v1/videos/{id}，返回同一个签名 id 并再次改写 URL', async () => {
  const resource = addVideoResource();
  const agg = aggregate([resource], 'video-query');
  const token = signVideoId(resource.id, 'upstream-video-2');
  const calls = stubFetch(() =>
    jsonResponse({
      id: 'upstream-video-2',
      status: 'completed',
      url: 'https://upstream.example/2.mp4',
      content_url: 'https://upstream.example/2/content',
      video_url: 'https://upstream.example/2/video',
    })
  );
  const res = fakeRes();
  await handleVideoQueryRequest({
    res,
    aggregate: agg,
    token,
    clientHeaders: {},
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].url, 'https://1.1.1.1/v1/videos/upstream-video-2');
  const payload = JSON.parse(Buffer.concat(res.chunks).toString('utf8'));
  assert.equal(payload.id, token);
  assert.equal(payload.url, `/cc/video-query/v1/videos/${token}/content`);
});

test('视频下载：GET /content，字节与 content-type/content-length 原样返回', async () => {
  const resource = addVideoResource();
  const agg = aggregate([resource], 'video-content');
  const token = signVideoId(resource.id, 'upstream-video-3');
  const bytes = Buffer.alloc(2048);
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = (index * 7) % 256;
  const calls = stubFetch(() =>
    new Response(bytes, {
      status: 200,
      headers: { 'content-type': 'video/mp4', 'content-length': String(bytes.length) },
    })
  );
  const res = fakeRes();
  await handleVideoContentRequest({ res, aggregate: agg, token, clientHeaders: {} });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].url, 'https://1.1.1.1/v1/videos/upstream-video-3/content');
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'video/mp4');
  assert.equal(res.headers['content-length'], String(bytes.length));
  assert.deepEqual(Buffer.concat(res.chunks), bytes);
});

test('视频 404 矩阵：篡改/格式错误/跨聚合/移除/停用均不触达上游', async () => {
  const resource = addVideoResource();
  const agg = aggregate([resource], 'video-404');
  const token = signVideoId(resource.id, 'upstream-video-4');
  const [prefix, payload, sig] = token.split('.');
  const tamperedPayload = `${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}`;
  const tamperedSig = `${sig.slice(0, -1)}${sig.endsWith('A') ? 'B' : 'A'}`;
  const invalid = [
    '',
    'sdv1-1-2',
    `${prefix}.${payload}`,
    `${prefix}.${payload}.${sig}.extra`,
    `${prefix}.${tamperedPayload}.${sig}`,
    `${prefix}.${payload}.${tamperedSig}`,
    'sdv1.!!!.AAAAAAAAAAAAAAAAAAAAAA',
  ];
  const calls = stubFetch(() => {
    throw new Error('非法视频 ID 不应触达上游');
  });
  for (const candidate of invalid) {
    await assert.rejects(
      handleVideoQueryRequest({ res: fakeRes(), aggregate: agg, token: candidate, clientHeaders: {} }),
      (err) => err instanceof HttpError && err.status === 404
    );
    await assert.rejects(
      handleVideoContentRequest({ res: fakeRes(), aggregate: agg, token: candidate, clientHeaders: {} }),
      (err) => err instanceof HttpError && err.status === 404
    );
  }
  assert.equal(calls.length, 0);

  const otherAggregate = aggregate([resource], 'other-video-gw');
  otherAggregate.config.modelIds = [];
  await assert.rejects(
    handleVideoQueryRequest({
      res: fakeRes(),
      aggregate: otherAggregate,
      token,
      clientHeaders: {},
    }),
    (err) => err instanceof HttpError && err.status === 404
  );

  db.prepare('UPDATE resources SET enabled = 0 WHERE id = ?').run(resource.id);
  assert.equal(verifyVideoId(token, agg), null);
  await assert.rejects(
    handleVideoQueryRequest({ res: fakeRes(), aggregate: agg, token, clientHeaders: {} }),
    (err) => err instanceof HttpError && err.status === 404
  );
  assert.equal(calls.length, 0);
});

test('视频上游过期：上游 404 返回 404；内容 512MB 上限在流式前拒绝', async () => {
  const resource = addVideoResource();
  const agg = aggregate([resource], 'video-expired');
  const token = signVideoId(resource.id, 'upstream-video-5');
  stubFetch(() =>
    jsonResponse({ error: { message: 'video expired' } }, 404)
  );
  await assert.rejects(
    handleVideoQueryRequest({ res: fakeRes(), aggregate: agg, token, clientHeaders: {} }),
    (err) => err instanceof AiUpstreamError && err.status === 404 && err.upstreamStatus === 404
  );

  assert.equal(MAX_VIDEO_CONTENT_BYTES, 512 * 1024 * 1024);
  stubFetch(
    () =>
      new Response('', {
        status: 200,
        headers: {
          'content-type': 'video/mp4',
          'content-length': String(MAX_VIDEO_CONTENT_BYTES + 1),
        },
      })
  );
  await assert.rejects(
    handleVideoContentRequest({ res: fakeRes(), aggregate: agg, token, clientHeaders: {} }),
    (err) => err instanceof AiUpstreamError && err.status === 502
  );
});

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
} = await import('../src/modules/ai-gateway/service.js');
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
function addVideoResource(typeConfig = {}) {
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
      typeConfig,
      limits: {},
    },
  });
}

/** 两行 video 模型：不同路径，用于验证签名行标识固定查询/下载端点。 */
function addMultiVideoResource() {
  counter += 1;
  return insertResource({
    slug: `video-multi-${counter}`,
    name: `视频多行 ${counter}`,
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
      model: 'sora-a',
      models: [
        {
          model: 'sora-a',
          upstream: 'sora-a-up',
          enabled: true,
          type: 'video',
          endpoints: [{ type: 'openai-video', path: '/v1/videos', method: 'POST' }],
        },
        {
          model: 'sora-b',
          upstream: 'sora-b-up',
          enabled: true,
          type: 'video',
          endpoints: [{ type: 'openai-video', path: '/v2/videos', method: 'POST' }],
        },
      ],
      endpoints: [{ type: 'openai-video', path: '/v1/videos', method: 'POST' }],
      baseUrl: 'https://1.1.1.1',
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
  assert.equal(usage[0].record, true);
});

test('视频多行：创建签名携带命中行，查询/下载用创建行端点；旧 ID 回退首行', async () => {
  const resource = addMultiVideoResource();
  const agg = aggregate([resource], 'video-multi-row');
  // 常规模式按客户端 model 精确选中第二行；主备会忽略名称取顺序第一。
  agg.config.strategy = 'normal';
  const createCalls = stubFetch(() => jsonResponse({ id: 'upstream-multi', status: 'queued' }));
  const createRes = fakeRes();
  await handleVideoCreateRequest({
    res: createRes,
    aggregate: agg,
    body: { model: 'sora-b', prompt: '海边', seconds: 3 },
    clientHeaders: {},
  });
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].url, 'https://1.1.1.1/v2/videos');
  const created = JSON.parse(Buffer.concat(createRes.chunks).toString('utf8'));
  const decoded = decodeVideoId(created.id);
  assert.equal(decoded.m, 1, '签名应携带命中的第 2 个 video 行');
  assert.equal(decoded.u, 'upstream-multi');

  const queryCalls = stubFetch(() => jsonResponse({ id: 'upstream-multi', status: 'completed' }));
  await handleVideoQueryRequest({
    res: fakeRes(),
    aggregate: agg,
    token: created.id,
    clientHeaders: {},
  });
  assert.equal(queryCalls.length, 1);
  assert.equal(queryCalls[0].init.method, 'GET');
  assert.equal(queryCalls[0].url, 'https://1.1.1.1/v2/videos/upstream-multi');

  const contentCalls = stubFetch(
    () =>
      new Response(Buffer.from([9, 8]), {
        status: 200,
        headers: { 'content-type': 'video/mp4' },
      })
  );
  await handleVideoContentRequest({
    res: fakeRes(),
    aggregate: agg,
    token: created.id,
    clientHeaders: {},
  });
  assert.equal(contentCalls.length, 1);
  assert.equal(contentCalls[0].url, 'https://1.1.1.1/v2/videos/upstream-multi/content');

  // 旧 ID 无行标识：保持旧行为回退首个启用 video 行（第 1 行 /v1/videos）。
  const legacyToken = signVideoId(resource.id, 'upstream-legacy');
  assert.deepEqual(Object.keys(decodeVideoId(legacyToken)).sort(), ['r', 't', 'u']);
  const legacyCalls = stubFetch(() => jsonResponse({ id: 'upstream-legacy', status: 'completed' }));
  await handleVideoQueryRequest({
    res: fakeRes(),
    aggregate: agg,
    token: legacyToken,
    clientHeaders: {},
  });
  assert.equal(legacyCalls.length, 1);
  assert.equal(legacyCalls[0].url, 'https://1.1.1.1/v1/videos/upstream-legacy');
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

function countingRes() {
  return {
    status: 0,
    headers: null,
    total: 0,
    writableEnded: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    write(chunk) {
      this.total += chunk.length;
      return true;
    },
    end() {
      this.ended = true;
    },
    on() {},
    once() {},
    destroy() {
      this.destroyed = true;
    },
  };
}

function byteStream(totalBytes, chunkSize = 4 * 1024 * 1024) {
  let sent = 0;
  return new ReadableStream({
    pull(controller) {
      if (sent >= totalBytes) {
        controller.close();
        return;
      }
      const size = Math.min(chunkSize, totalBytes - sent);
      controller.enqueue(new Uint8Array(size));
      sent += size;
    },
  });
}

test('视频内容：32MB–512MB 可达，100MB 声明长度流式转发且只受 512MB 限制', async () => {
  const resource = addVideoResource();
  const agg = aggregate([resource], 'video-large-content');
  const token = signVideoId(resource.id, 'upstream-video-large');
  const totalBytes = 100 * 1024 * 1024;
  const calls = stubFetch(
    () =>
      new Response(byteStream(totalBytes), {
        status: 200,
        headers: {
          'content-type': 'video/mp4',
          'content-length': String(totalBytes),
        },
      })
  );
  const res = countingRes();
  await handleVideoContentRequest({ res, aggregate: agg, token, clientHeaders: {} });
  assert.equal(calls.length, 1);
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-length'], String(totalBytes));
  assert.equal(res.total, totalBytes);
  assert.equal(res.ended, true);
});

async function assertInvalidSecondsRejected() {
  const resource = addVideoResource();
  const agg = aggregate([resource], 'video-seconds-bound');
  const calls = stubFetch(() => {
    throw new Error('非法 seconds 不应触达上游');
  });
  for (const seconds of [Infinity, -1, 0, 3601, 1e300, Number.NaN]) {
    await assert.rejects(
      handleVideoCreateRequest({
        res: fakeRes(),
        aggregate: agg,
        body: { model: 'sora', prompt: '海边', seconds },
        clientHeaders: {},
      }),
      (err) => err instanceof HttpError && err.status === 400
    );
  }
  assert.equal(calls.length, 0);

  const conflictCalls = stubFetch(() => {
    throw new Error('seconds/duration 冲突不应触达上游');
  });
  await assert.rejects(
    handleVideoCreateRequest({
      res: fakeRes(),
      aggregate: agg,
      body: { model: 'sora', prompt: '海边', seconds: 5, duration: 10 },
      clientHeaders: {},
    }),
    (err) => err instanceof HttpError && err.status === 400 && /冲突/.test(err.message)
  );
  assert.equal(conflictCalls.length, 0);
  // 两个字段一致时不算冲突，允许上游按同一时长执行。
  stubFetch(() => jsonResponse({ id: 'upstream-equal-duration', status: 'queued', seconds: 5 }));
  await handleVideoCreateRequest({
    res: fakeRes(),
    aggregate: agg,
    body: { model: 'sora', prompt: '海边', seconds: 5, duration: '5' },
    clientHeaders: {},
  });

  const limited = addVideoResource({ durations: [5, 10] });
  const limitedCalls = stubFetch(() => {
    throw new Error('超过类型配置时长不应触达上游');
  });
  await assert.rejects(
    handleVideoCreateRequest({
      res: fakeRes(),
      aggregate: aggregate([limited], 'video-seconds-config'),
      body: { model: 'sora', prompt: '海边', seconds: 11 },
      clientHeaders: {},
    }),
    (err) => err instanceof HttpError && err.status === 400 && /最多 10 秒/.test(err.message)
  );
  assert.equal(limitedCalls.length, 0);
  return limited;
}

async function assertSecondsFallbackUsage(limited) {
  // 上游无时长时回退客户端请求值，并标记 estimated；上游超范围时同样回退。
  stubFetch(() =>
    jsonResponse({ id: 'upstream-seconds-1', status: 'queued' })
  );
  const fallbackUsage = [];
  await handleVideoCreateRequest({
    res: fakeRes(),
    aggregate: aggregate([limited], 'video-seconds-fallback'),
    body: { model: 'sora', prompt: '海边', seconds: 7 },
    clientHeaders: {},
    onUsage: (value) => fallbackUsage.push(value),
  });
  assert.equal(fallbackUsage[0].detail.units.video_seconds, 7);
  assert.equal(fallbackUsage[0].detail.usage_estimated, true);

  stubFetch(() =>
    jsonResponse({ id: 'upstream-seconds-2', status: 'queued', seconds: 1e300 })
  );
  const overflowUsage = [];
  await handleVideoCreateRequest({
    res: fakeRes(),
    aggregate: aggregate([limited], 'video-seconds-overflow'),
    body: { model: 'sora', prompt: '海边', seconds: 7 },
    clientHeaders: {},
    onUsage: (value) => overflowUsage.push(value),
  });
  assert.equal(overflowUsage[0].detail.units.video_seconds, 7);
  assert.equal(overflowUsage[0].detail.usage_estimated, true);

  stubFetch(() => jsonResponse({ id: 'upstream-seconds-3', status: 'queued', seconds: 5 }));
  const upstreamUsage = [];
  await handleVideoCreateRequest({
    res: fakeRes(),
    aggregate: aggregate([limited], 'video-seconds-upstream'),
    body: { model: 'sora', prompt: '海边', seconds: 7 },
    clientHeaders: {},
    onUsage: (value) => upstreamUsage.push(value),
  });
  assert.equal(upstreamUsage[0].detail.units.video_seconds, 5);
  assert.equal(upstreamUsage[0].detail.usage_estimated, undefined);
}

test('视频创建：客户端 seconds 必须是有限正数，且不超过类型配置/硬上限', async () => {
  await assertSecondsFallbackUsage(await assertInvalidSecondsRejected());
});

test('视频创建：嵌套 data/result 中的 URL 也改写为签名内容地址', async () => {
  const resource = addVideoResource();
  const agg = aggregate([resource], 'video-nested-url');
  stubFetch(() =>
    jsonResponse({
      id: 'upstream-nested',
      status: 'completed',
      data: {
        url: 'https://upstream.example/1.mp4',
        items: [{ content_url: 'https://upstream.example/2' }],
      },
      result: { video_url: 'https://upstream.example/3' },
    })
  );
  const res = fakeRes();
  await handleVideoCreateRequest({
    res,
    aggregate: agg,
    body: { model: 'sora', prompt: '海边', seconds: 2 },
    clientHeaders: {},
  });
  const payload = JSON.parse(Buffer.concat(res.chunks).toString('utf8'));
  const contentUrl = `/cc/video-nested-url/v1/videos/${payload.id}/content`;
  assert.equal(payload.data.url, contentUrl);
  assert.equal(payload.data.items[0].content_url, contentUrl);
  assert.equal(payload.result.video_url, contentUrl);
  assert.ok(!JSON.stringify(payload).includes('https://upstream.example'));
});

import assert from 'node:assert/strict';
import http from 'node:http';
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { headersOnlyRequest, rawRequest } from './helpers/b4-raw-http.ts';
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
  rawPayload: Buffer;
  headers: Record<string, string>;
};
type InjectOptions = {
  method: string;
  url: string;
  payload?: string | Buffer;
  headers?: Record<string, string>;
};
type AppWithInject = B5aContext['app'] & {
  inject: (options: InjectOptions) => Promise<InjectResult>;
};
type Context = Omit<B5aContext, 'app'> & { app: AppWithInject };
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
  typeConfig?: Record<string, unknown>;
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
type RawRequestOptions = {
  method?: string;
  path?: string;
  headers?: Record<string, string>;
  body?: Buffer | string;
};
type CallRecord = {
  url: string;
  headers: IncomingHttpHeaders;
  body: Buffer;
};

// 批次 10j：app.services 在多入口 seam 交集下退化为 never，边界收窄到组合根 RuntimeServices。
function requireServices(context: Context): RuntimeServices {
  assert.ok(context.app.services, 'services 未装配');
  return context.app.services as RuntimeServices;
}

function startUpstream(handler: UpstreamHandler) {
  const server = http.createServer(handler);
  return new Promise<{ server: http.Server; port: number }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, port: (server.address() as AddressInfo).port }),
    ),
  );
}

function seedAudio(db: B5aContext['db'], key: B5aContext['key'], port: number) {
  const ttsId = seedAiResource(db, {
    slug: 'tts-res',
    model: 'tts-up',
    mappings: ['tts-model'],
    type: 'tts',
    protocol: 'openai',
    endpoints: [{ name: 'tts', type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig: { provider: 'openai' },
    baseUrl: `http://127.0.0.1:${port}`,
  } as SeedResourceOptions);
  assert.ok(key, 'secret.key 未生成');
  seedUpstreamKey(db, key, ttsId, { key: 'sk-tts' } as SeedUpstreamKeyOptions);
  const asrId = seedAiResource(db, {
    slug: 'asr-res',
    model: 'asr-up',
    mappings: ['asr-model'],
    type: 'asr',
    protocol: 'openai',
    endpoints: [
      {
        name: 'asr',
        type: 'audio-transcription',
        path: '/v1/audio/transcriptions',
        method: 'POST',
      },
    ],
    baseUrl: `http://127.0.0.1:${port}`,
  } as SeedResourceOptions);
  assert.ok(key, 'secret.key 未生成');
  seedUpstreamKey(db, key, asrId, { key: 'sk-asr' } as SeedUpstreamKeyOptions);
  seedAiAggregate(db, {
    slug: 'audio-agg',
    token: 'audio-token',
    targets: [
      { resourceId: ttsId, model: 'tts-up', type: 'tts', priority: 10, weight: 10 },
      { resourceId: asrId, model: 'asr-up', type: 'asr', priority: 10, weight: 10 },
    ],
  } as SeedAggregateOptions);
}

async function setup(t: TestContext) {
  const calls: CallRecord[] = [];
  let ttsBytes: Buffer = Buffer.from('ID3-audio-bytes');
  let ttsMode = 'audio';
  const upstream = await startUpstream((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      assert.ok(req.url, '缺少请求 url');
      calls.push({ url: req.url, headers: req.headers, body });
      if (req.url.endsWith('/audio/speech')) {
        if (ttsMode === 'json') {
          res.writeHead(200, { 'content-type': 'text/canary-upstream-type' });
          return res.end('{"not":"audio"}');
        }
        res.writeHead(200, {
          'content-type': 'audio/mpeg',
          'content-length': ttsBytes.length,
        });
        return res.end(ttsBytes);
      }
      const payload = Buffer.from(
        JSON.stringify({ text: '转写结果', usage: { seconds: 2 }, model: 'asr-up' }),
      );
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': payload.length });
      res.end(payload);
    });
  });
  const loopback = createLoopbackFetch((url, init) => globalThis.fetch(url, init));
  const context = await (createB5aApp as CreateB5aAppSeam)({
    fetchImpl: loopback.fetchImpl,
    seed: ({ db, key }) => seedAudio(db, key, upstream.port),
  });
  t.after(async () => {
    upstream.server.closeAllConnections?.();
    await closeB5a(context);
    await new Promise((resolve) => upstream.server.close(resolve));
  });
  return {
    context,
    calls,
    setTtsBytes: (value: Buffer) => (ttsBytes = value),
    setTtsMode: (value: string) => (ttsMode = value),
  };
}

const AUTH = { 'x-api-key': 'audio-token' };

function multipart(boundary: string, model: string, fileBytes: Buffer) {
  const parts = [
    `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n`,
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
  ];
  return Buffer.concat([
    Buffer.from(parts[0]),
    Buffer.from(parts[1]),
    fileBytes,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
}

test('B5a-AC-05：TTS 完整音频二进制、Content-Length、300 码点校验', async (t) => {
  const env = await setup(t);
  const post = (body: unknown) =>
    env.context.app.inject({
      method: 'POST',
      url: '/ai/audio-agg/v1/audio/speech',
      headers: { ...AUTH, 'content-type': 'application/json' },
      payload: JSON.stringify(body),
    });
  const empty = await post({ model: 'tts-model', input: '   ', voice: 'alloy' });
  assert.equal(empty.statusCode, 400);
  const tooLong = await post({ model: 'tts-model', input: 'a'.repeat(301), voice: 'alloy' });
  assert.equal(tooLong.statusCode, 400);
  assert.equal(env.calls.length, 0, '参数错误不得触达上游');

  env.setTtsBytes(Buffer.from('ID3-audio-bytes'));
  const ok = await post({ model: 'tts-model', input: '你好', voice: 'alloy' });
  assert.equal(ok.statusCode, 200, ok.payload);
  assert.equal(ok.headers['content-type'], 'audio/mpeg');
  assert.equal(Number(ok.headers['content-length']), Buffer.from('ID3-audio-bytes').length);
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.equal(ok.rawPayload.toString(), 'ID3-audio-bytes');
  assert.equal(env.calls.length, 1);
  assert.match(String(env.calls[0].headers.authorization), /^Bearer sk-tts$/);

  env.setTtsMode('json');
  const nonAudio = await post({ model: 'tts-model', input: '你好', voice: 'alloy' });
  assert.equal(nonAudio.statusCode, 502);
  assert.doesNotMatch(nonAudio.payload, /canary-upstream-type/, '上游 content-type 不得回显');
  assert.match(JSON.parse(nonAudio.payload).error.message, /非音频内容/);
});

test('B5a-AC-05：ASR multipart 原样转发、model 原位改写、415/413/503', async (t) => {
  const env = await setup(t);
  const boundary = 'test-boundary-123';
  const fileBytes = Buffer.from('RIFF-fake-wav-bytes');
  const body = multipart(boundary, 'client-model', fileBytes);

  const notMultipart = await env.context.app.inject({
    method: 'POST',
    url: '/ai/audio-agg/v1/audio/transcriptions',
    headers: { ...AUTH, 'content-type': 'application/json' },
    payload: '{}',
  });
  assert.equal(notMultipart.statusCode, 415);
  const missingBoundary = await env.context.app.inject({
    method: 'POST',
    url: '/ai/audio-agg/v1/audio/transcriptions',
    headers: { ...AUTH, 'content-type': 'multipart/form-data' },
    payload: body,
  });
  assert.equal(missingBoundary.statusCode, 415);

  const response = await env.context.app.inject({
    method: 'POST',
    url: '/ai/audio-agg/v1/audio/transcriptions',
    headers: { ...AUTH, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: body,
  });
  assert.equal(response.statusCode, 200, response.payload);
  assert.equal(JSON.parse(response.payload).text, '转写结果');
  assert.equal(env.calls.length, 1);
  const forwarded = env.calls[0];
  assert.match(String(forwarded.headers['content-type']), /^multipart\/form-data;\s*boundary=/i);
  const text = forwarded.body.toString('latin1');
  assert.match(text, /name="model"\r\n\r\nasr-up\r\n/);
  assert.doesNotMatch(text, /client-model/);
  assert.ok(forwarded.body.includes(fileBytes), '文件字节不得改变');

  const base = await env.context.listen();
  const port = Number(new URL(base).port);
  const tooLarge = await headersOnlyRequest(port, {
    path: '/ai/audio-agg/v1/audio/transcriptions',
    headers: { ...AUTH, 'content-type': `multipart/form-data; boundary=${boundary}` },
    declaredLength: 25 * 1024 * 1024 + 1,
  });
  assert.equal(tooLarge.status, 413);
});

test('B5a-AC-05：ASR 并发已满 503 + Retry-After 2', async (t) => {
  const env = await setup(t);
  const boundary = 'test-boundary-123';
  const body = multipart(boundary, 'client-model', Buffer.from('RIFF-fake-wav-bytes'));
  const base = await env.context.listen();
  const port = Number(new URL(base).port);
  const runtime = requireServices(env.context).b5a.runtime;
  const release1 = runtime.state.acquireAsrCapacity();
  const release2 = runtime.state.acquireAsrCapacity();
  assert.ok(release1 && release2, 'ASR 容量获取失败');
  try {
    const busy = await rawRequest(port, {
      method: 'POST',
      path: '/ai/audio-agg/v1/audio/transcriptions',
      headers: { ...AUTH, 'content-type': `multipart/form-data; boundary=${boundary}` },
      body,
    } as RawRequestOptions);
    assert.equal(busy.status, 503);
    assert.equal(busy.headers['retry-after'], '2');
    assert.equal(JSON.parse(busy.text).error.code, 'asr_capacity_exceeded');
  } finally {
    release1();
    release2();
  }
});

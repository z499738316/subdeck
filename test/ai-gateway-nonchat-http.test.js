import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { sendJson, startFakeServer } from './helpers/fake-http-server.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-nonchat-http-'));
const TOKEN = 'nonchat-http-access-token';
const UPSTREAM_KEY = 'nonchat-http-upstream-key-5c1f';
const AUDIO_MARKER = 'AUDIO_SECRET_BYTES_MARKER_2f8d';
const VIDEO_MARKER = 'VIDEO_SECRET_BYTES_MARKER_71aa';
const TRANSCRIPT_MARKER = 'ASR_SECRET_TRANSCRIPT_9f3a';
const SPEAKER_MARKER = 'SPEAKER_SECRET_ID_77bd';
const BOUNDARY = '----subdeck-e2e-asr-boundary-42';

const VIDEO_BYTES = Buffer.concat([
  Buffer.from(VIDEO_MARKER),
  Buffer.alloc(2048, 0x5a),
]);
const AUDIO_BYTES = Buffer.alloc(512, 0x33);

function buildWav(seconds, sampleRate = 8000) {
  const dataSize = Math.floor(seconds * sampleRate) * 2;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(dataSize, 40);
  const data = Buffer.alloc(dataSize);
  // 音频内容标记放在 PCM 数据里，验证不会进入日志或数据库。
  Buffer.from(AUDIO_MARKER).copy(data, 64);
  return Buffer.concat([header, data]);
}

function buildMultipartAudio(wav, model = 'asr-model') {
  return Buffer.concat([
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n`
    ),
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="sample.wav"\r\nContent-Type: audio/wav\r\n\r\n`
    ),
    wav,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}

let mock = null;
let child = null;
let base = '';
let cookie = '';
let serverLog = '';
const ids = {};
let videoToken = '';

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`临时服务提前退出（${child.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/auth/me`);
      if (response.ok) return;
    } catch {
      /* 尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

async function gateway(slug, pathname, { method = 'POST', headers = {}, body, rawBody, contentType } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  if (contentType) finalHeaders['content-type'] = contentType;
  const response = await fetch(`${base}/cc/${slug}${pathname}`, {
    method,
    headers: finalHeaders,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  let json = null;
  try {
    json = buffer.length ? JSON.parse(buffer.toString('utf8')) : null;
  } catch {
    json = null;
  }
  return { response, buffer, text: buffer.toString('utf8'), json };
}

test.before(async () => {
  mock = await startFakeServer((req, res, body, entry) => {
    if (req.url === '/v1/embeddings' && req.method === 'POST') {
      sendJson(res, 200, {
        object: 'list',
        data: [{ object: 'embedding', index: 0, embedding: [0.1, 0.2] }],
        model: 'embedding-model',
        usage: { prompt_tokens: 4, total_tokens: 4 },
      });
      return;
    }
    if (req.url === '/v1/rerank' && req.method === 'POST') {
      sendJson(res, 200, { results: [{ index: 0, relevance_score: 0.8 }] });
      return;
    }
    if (req.url === '/v1/audio/speech' && req.method === 'POST') {
      res.writeHead(200, {
        'content-type': 'audio/mpeg',
        'content-length': String(AUDIO_BYTES.length),
      });
      res.end(AUDIO_BYTES);
      return;
    }
    if (req.url === '/v1/audio/transcriptions' && req.method === 'POST') {
      assert.match(entry.headers['content-type'], new RegExp(`boundary=${BOUNDARY}`));
      sendJson(res, 200, {
        text: TRANSCRIPT_MARKER,
        speakers: [{ speaker_id: SPEAKER_MARKER }],
        segments: [{ speaker_id: SPEAKER_MARKER, text: TRANSCRIPT_MARKER }],
      });
      return;
    }
    if (req.url === '/v1/images/generations' && req.method === 'POST') {
      sendJson(res, 200, { created: 1, data: [{ url: 'https://images.example/1.png' }] });
      return;
    }
    if (req.url === '/v1/moderations' && req.method === 'POST') {
      sendJson(res, 200, { results: [{ flagged: false }], usage: { prompt_tokens: 3 } });
      return;
    }
    if (req.url === '/v1/videos' && req.method === 'POST') {
      sendJson(res, 200, {
        id: 'upstream-video-e2e',
        object: 'video',
        status: 'queued',
        url: 'https://videos.example/e2e.mp4',
        content_url: 'https://videos.example/e2e/content',
        video_url: 'https://videos.example/e2e/video',
        seconds: 2,
      });
      return;
    }
    if (req.url === '/v1/videos/upstream-video-e2e' && req.method === 'GET') {
      sendJson(res, 200, {
        id: 'upstream-video-e2e',
        status: 'completed',
        url: 'https://videos.example/e2e.mp4',
        content_url: 'https://videos.example/e2e/content',
      });
      return;
    }
    if (req.url === '/v1/videos/upstream-video-e2e/content' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'video/mp4',
        'content-length': String(VIDEO_BYTES.length),
      });
      res.end(VIDEO_BYTES);
      return;
    }
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      sendJson(res, 200, {
        id: 'chatcmpl-nonchat-e2e',
        object: 'chat.completion',
        model: 'chat-model',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' },
        ],
        usage: { prompt_tokens: 2, completion_tokens: 1 },
      });
      return;
    }
    if (req.url === '/v1/messages' && req.method === 'POST') {
      sendJson(res, 200, {
        id: 'msg_nonchat_e2e',
        type: 'message',
        role: 'assistant',
        model: 'chat-model',
        content: [{ type: 'text', text: 'pong' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 2, output_tokens: 1 },
      });
      return;
    }
    sendJson(res, 404, { error: { message: 'mock not found' } });
  });

  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'server.js'], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(port),
      HOST: '127.0.0.1',
      SUBSTORE_EMBEDDED: 'false',
      ADMIN_PASSWORD: '',
      AI_THINKING_MODE: 'off',
      TRUST_PROXY: '127.0.0.1',
      PROXY_SECRET: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();

  const setup = await api('/api/auth/setup', {
    method: 'POST',
    body: { username: 'nonchattest', password: 'non-chat-http-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie);

  const createResource = async (key, modelType, model, endpoints) => {
    const created = await api('/api/resources', {
      method: 'POST',
      body: {
        name: `非对话 ${key}`,
        slug: `nonchat-${key}`,
        kind: 'ai_model',
        enabled: true,
        ai: {
          protocol: 'openai',
          modelType,
          baseUrl: mock.url,
          model,
          auth: 'bearer',
          allowPrivate: true,
          apiKey: UPSTREAM_KEY,
          endpoints,
        },
      },
    });
    assert.equal(created.response.status, 201, created.text);
    ids[key] = created.json.resource.id;
    return created.json.resource;
  };

  await createResource('embedding', 'embedding', 'embedding-model', [
    { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
  ]);
  await createResource('rerank', 'rerank', 'rerank-model', [
    { type: 'jina-rerank', path: '/v1/rerank', method: 'POST' },
  ]);
  await createResource('tts', 'tts', 'tts-model', [
    { type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' },
  ]);
  await createResource('asr', 'asr', 'asr-model', [
    { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
  ]);
  await createResource('image', 'image', 'image-model', [
    { type: 'image-generation', path: '/v1/images/generations', method: 'POST' },
  ]);
  await createResource('moderation', 'moderation', 'moderation-model', [
    { type: 'moderation', path: '/v1/moderations', method: 'POST' },
  ]);
  await createResource('video', 'video', 'video-model', [
    { type: 'openai-video', path: '/v1/videos', method: 'POST' },
  ]);
  await createResource('chat', 'chat', 'chat-model', [
    { type: 'openai', path: '/v1/chat/completions', method: 'POST' },
  ]);

  const createAggregate = async (slug, modelIds, { enabled = true, scene = 'chat' } = {}) => {
    const created = await api('/api/aggregates', {
      method: 'POST',
      body: {
        name: slug,
        slug,
        kind: 'ai',
        enabled,
        accessToken: TOKEN,
        config: { modelIds, strategy: 'first', failover: false, scene },
      },
    });
    assert.equal(created.response.status, 201, created.text);
    return created.json.aggregate;
  };

  await createAggregate('nonchat-embedding', [ids.embedding], { scene: 'embedding' });
  await createAggregate('nonchat-rerank', [ids.rerank], { scene: 'rerank' });
  await createAggregate('nonchat-speech', [ids.tts, ids.asr], { scene: 'speech' });
  await createAggregate('nonchat-image', [ids.image], { scene: 'image' });
  await createAggregate('nonchat-moderation', [ids.moderation], { scene: 'moderation' });
  await createAggregate('nonchat-video', [ids.video], { scene: 'video' });
  await createAggregate('nonchat-chat', [ids.chat]);
  await createAggregate('nonchat-disabled', [ids.embedding], {
    enabled: false,
    scene: 'embedding',
  });
  const budget = await createAggregate('nonchat-budget', [ids.embedding], {
    scene: 'embedding',
  });
  const saved = await api(`/api/aggregates/${budget.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, dailyTokens: 1 } },
  });
  assert.equal(saved.response.status, 200, saved.text);
});

test.after(async () => {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (child.exitCode === null) child.kill('SIGKILL');
  }
  if (mock) await mock.close();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* Windows 文件锁 */
  }
});

const auth = { authorization: `Bearer ${TOKEN}` };

test('非对话入口：向量/重排/图像/审核/语音全部走真实 HTTP 路由', async () => {
  const embeddings = await gateway('nonchat-embedding', '/v1/embeddings', {
    headers: auth,
    body: { model: 'embedding-model', input: '你好' },
  });
  assert.equal(embeddings.response.status, 200, embeddings.text);
  assert.deepEqual(embeddings.json.data[0].embedding, [0.1, 0.2]);

  const rerank = await gateway('nonchat-rerank', '/v1/rerank', {
    headers: auth,
    body: { model: 'rerank-model', query: '甲', documents: ['甲', '乙'] },
  });
  assert.equal(rerank.response.status, 200, rerank.text);
  assert.equal(rerank.json.results[0].relevance_score, 0.8);

  const image = await gateway('nonchat-image', '/v1/images/generations', {
    headers: auth,
    body: { model: 'image-model', prompt: '猫', n: 1 },
  });
  assert.equal(image.response.status, 200, image.text);
  assert.equal(image.json.data.length, 1);

  const moderation = await gateway('nonchat-moderation', '/v1/moderations', {
    headers: auth,
    body: { model: 'moderation-model', input: 'hello' },
  });
  assert.equal(moderation.response.status, 200, moderation.text);
  assert.equal(moderation.json.results[0].flagged, false);

  const speech = await gateway('nonchat-speech', '/v1/audio/speech', {
    headers: auth,
    body: { model: 'tts-model', input: '你好', voice: 'alloy' },
  });
  assert.equal(speech.response.status, 200, speech.text);
  assert.equal(speech.response.headers.get('content-type'), 'audio/mpeg');
  assert.equal(speech.response.headers.get('content-length'), String(AUDIO_BYTES.length));
  assert.deepEqual(speech.buffer, AUDIO_BYTES);

  const seen = mock.requests.map((entry) => `${entry.method} ${entry.url}`);
  assert.ok(seen.includes('POST /v1/embeddings'));
  assert.ok(seen.includes('POST /v1/rerank'));
  assert.ok(seen.includes('POST /v1/images/generations'));
  assert.ok(seen.includes('POST /v1/moderations'));
  assert.ok(seen.includes('POST /v1/audio/speech'));
  const upstream = mock.requests.find((entry) => entry.url === '/v1/embeddings');
  assert.equal(upstream.headers.authorization, `Bearer ${UPSTREAM_KEY}`);
});

test('ASR：multipart 原始字节与 boundary 到达上游，响应 JSON 透传', async () => {
  const baseline = mock.requests.length;
  const wav = buildWav(2);
  const rawBody = buildMultipartAudio(wav);
  const result = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
    headers: auth,
    rawBody,
    contentType: `multipart/form-data; boundary=${BOUNDARY}`,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(result.json.text, TRANSCRIPT_MARKER);
  assert.equal(mock.requests.length, baseline + 1);
  const upstream = mock.requests.at(-1);
  assert.equal(upstream.url, '/v1/audio/transcriptions');
  assert.deepEqual(upstream.rawBody, rawBody);
  assert.match(upstream.headers['content-type'], new RegExp(`boundary=${BOUNDARY}`));
});

test('ASR：非 multipart 415、超限 413，均不触达上游', async () => {
  const baseline = mock.requests.length;
  const wrongType = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
    headers: auth,
    rawBody: Buffer.from('audio'),
    contentType: 'audio/wav',
  });
  assert.equal(wrongType.response.status, 415, wrongType.text);
  assert.equal(mock.requests.length, baseline);

  const port = new URL(base).port;
  const status = await new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/cc/nonchat-speech/v1/audio/transcriptions',
        method: 'POST',
        headers: {
          ...auth,
          'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
          'content-length': String(25 * 1024 * 1024 + 1),
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      }
    );
    req.on('error', reject);
    req.end();
    setTimeout(() => req.destroy(), 2000);
  });
  assert.equal(status, 413);
  assert.equal(mock.requests.length, baseline);
});

test('视频：创建/查询/下载全链路，URL 改写为签名 ID 且 GET only', async () => {
  const created = await gateway('nonchat-video', '/v1/videos', {
    headers: auth,
    body: { model: 'video-model', prompt: '海边', seconds: 2 },
  });
  assert.equal(created.response.status, 200, created.text);
  videoToken = created.json.id;
  assert.match(videoToken, /^sdv1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{22}$/);
  for (const key of ['url', 'content_url', 'video_url']) {
    assert.equal(
      created.json[key],
      `/cc/nonchat-video/v1/videos/${encodeURIComponent(videoToken)}/content`
    );
  }

  const query = await gateway('nonchat-video', `/v1/videos/${encodeURIComponent(videoToken)}`, {
    method: 'GET',
    headers: auth,
  });
  assert.equal(query.response.status, 200, query.text);
  assert.equal(query.json.id, videoToken);
  assert.equal(
    query.json.url,
    `/cc/nonchat-video/v1/videos/${encodeURIComponent(videoToken)}/content`
  );

  const content = await gateway(
    'nonchat-video',
    `/v1/videos/${encodeURIComponent(videoToken)}/content`,
    {
      method: 'GET',
      headers: auth,
    }
  );
  assert.equal(content.response.status, 200, content.text);
  assert.equal(content.response.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(content.buffer, VIDEO_BYTES);

  const upstream = mock.requests.filter((entry) => entry.url.startsWith('/v1/videos'));
  assert.deepEqual(
    upstream.map((entry) => `${entry.method} ${entry.url}`),
    [
      'POST /v1/videos',
      'GET /v1/videos/upstream-video-e2e',
      'GET /v1/videos/upstream-video-e2e/content',
    ]
  );
});

test('视频：HEAD/篡改 ID/未知路径/方法错误的状态与 Allow 头', async () => {
  const baseline = mock.requests.length;
  const head = await fetch(
    `${base}/cc/nonchat-video/v1/videos/${encodeURIComponent(videoToken)}/content`,
    { method: 'HEAD', headers: auth }
  );
  assert.equal(head.status, 405);
  assert.equal(head.headers.get('allow'), 'GET, OPTIONS');

  const postQuery = await fetch(
    `${base}/cc/nonchat-video/v1/videos/${encodeURIComponent(videoToken)}`,
    { method: 'POST', headers: auth }
  );
  assert.equal(postQuery.status, 405);
  assert.equal(postQuery.headers.get('allow'), 'GET, OPTIONS');

  const [prefix, payload, sig] = videoToken.split('.');
  const tampered = `${prefix}.${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}.${sig}`;
  for (const pathname of [
    `/v1/videos/${encodeURIComponent(tampered)}`,
    `/v1/videos/${encodeURIComponent(tampered)}/content`,
  ]) {
    const result = await gateway('nonchat-video', pathname, { method: 'GET', headers: auth });
    assert.equal(result.response.status, 404, result.text);
  }
  assert.equal(mock.requests.length, baseline, '非法视频 ID 不得触达上游');

  const getEmbeddings = await gateway('nonchat-embedding', '/v1/embeddings', {
    method: 'GET',
    headers: auth,
  });
  assert.equal(getEmbeddings.response.status, 405);
  assert.equal(getEmbeddings.response.headers.get('allow'), 'POST, OPTIONS');
  assert.ok(getEmbeddings.json.error);

  const unknown = await gateway('nonchat-embedding', '/v1/unknown', {
    method: 'GET',
    headers: auth,
  });
  assert.equal(unknown.response.status, 404, unknown.text);
  assert.match(unknown.response.headers.get('content-type'), /application\/json/);
  assert.ok(unknown.json.error);
});

test('鉴权、停用聚合、OPTIONS 与模型列表字段', async () => {
  const noAuth = await gateway('nonchat-embedding', '/v1/embeddings', {
    body: { model: 'embedding-model', input: 'x' },
  });
  assert.equal(noAuth.response.status, 401);

  const disabled = await fetch(`${base}/cc/nonchat-disabled/v1/embeddings`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'embedding-model', input: 'x' }),
  });
  assert.equal(disabled.status, 404);

  const options = await fetch(`${base}/cc/nonchat-embedding/v1/embeddings`, {
    method: 'OPTIONS',
  });
  assert.equal(options.status, 204);

  const embeddingModels = await gateway('nonchat-embedding', '/v1/models', {
    method: 'GET',
    headers: auth,
  });
  assert.equal(embeddingModels.response.status, 200, embeddingModels.text);
  assert.equal(embeddingModels.json.data[0].model_type, 'embedding');
  assert.ok(Array.isArray(embeddingModels.json.data[0].capabilities));

  const videoModels = await gateway('nonchat-video', '/v1/models', {
    method: 'GET',
    headers: auth,
  });
  assert.equal(videoModels.json.data[0].model_type, 'video');
  const chatModels = await gateway('nonchat-chat', '/v1/models', {
    method: 'GET',
    headers: auth,
  });
  assert.equal(chatModels.json.data[0].model_type, 'chat');

  const detail = await gateway('nonchat-video', `/v1/models/${encodeURIComponent('video-model')}`, {
    method: 'GET',
    headers: auth,
  });
  assert.equal(detail.response.status, 200, detail.text);
  assert.equal(detail.json.model_type, 'video');
});

test('预算：对话与非对话共用聚合预算，超额 429 且不再请求上游', async () => {
  const first = await gateway('nonchat-budget', '/v1/embeddings', {
    headers: auth,
    body: { model: 'embedding-model', input: '预算一' },
  });
  assert.equal(first.response.status, 200, first.text);
  const baseline = mock.requests.length;

  const second = await gateway('nonchat-budget', '/v1/embeddings', {
    headers: auth,
    body: { model: 'embedding-model', input: '预算二' },
  });
  assert.equal(second.response.status, 429, second.text);
  assert.equal(mock.requests.length, baseline);
  assert.equal(second.json.error.code, 'ai_budget_exceeded');
});

test('旧对话入口回归：/v1/chat/completions 与 /v1/messages 仍可用', async () => {
  const openai = await gateway('nonchat-chat', '/v1/chat/completions', {
    headers: auth,
    body: { model: 'chat-model', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(openai.response.status, 200, openai.text);
  assert.equal(openai.json.choices[0].message.content, 'pong');

  const anthropic = await fetch(`${base}/cc/nonchat-chat/v1/messages`, {
    method: 'POST',
    headers: {
      ...auth,
      'content-type': 'application/json',
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: 'chat-model',
      max_tokens: 16,
      messages: [{ role: 'user', content: 'hi' }],
    }),
  });
  const payload = await anthropic.json();
  assert.equal(anthropic.status, 200, JSON.stringify(payload));
  assert.equal(payload.type, 'message');
});

test('隐私：日志与数据库不落上游 Key、音频/视频字节、转写与声纹', async () => {
  const logs = await api('/api/logs/access?kind=ai&range=24h&pageSize=100');
  assert.equal(logs.response.status, 200, logs.text);
  const serialized = logs.text;
  for (const secret of [
    UPSTREAM_KEY,
    AUDIO_MARKER,
    VIDEO_MARKER,
    TRANSCRIPT_MARKER,
    SPEAKER_MARKER,
  ]) {
    assert.ok(!serialized.includes(secret), `访问日志泄漏 ${secret}`);
    assert.ok(!serverLog.includes(secret), `服务日志泄漏 ${secret}`);
  }
  const dbFiles = ['subdeck.db', 'subdeck.db-wal'];
  for (const name of dbFiles) {
    const file = path.join(dataDir, name);
    if (!fs.existsSync(file)) continue;
    const bytes = fs.readFileSync(file);
    for (const secret of [
      UPSTREAM_KEY,
      AUDIO_MARKER,
      VIDEO_MARKER,
      TRANSCRIPT_MARKER,
      SPEAKER_MARKER,
    ]) {
      assert.ok(!bytes.includes(Buffer.from(secret)), `${name} 泄漏 ${secret}`);
    }
  }
});

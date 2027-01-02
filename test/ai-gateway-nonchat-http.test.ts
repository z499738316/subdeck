import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';

import { sendJson, startFakeServer } from './helpers/fake-http-server.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-nonchat-http-'));
// 3.0 空库不生成 secret.key；AI 资源写 API Key 需要配对 key（见 schema-3.0 §9）。
generateSecretKey(path.join(dataDir, 'secret.key'));
const TOKEN = 'nonchat-http-access-token';
const UPSTREAM_KEY = 'nonchat-http-upstream-key-5c1f';
const AUDIO_MARKER = 'AUDIO_SECRET_BYTES_MARKER_2f8d';
const VIDEO_MARKER = 'VIDEO_SECRET_BYTES_MARKER_71aa';
const TRANSCRIPT_MARKER = 'ASR_SECRET_TRANSCRIPT_9f3a';
const SPEAKER_MARKER = 'SPEAKER_SECRET_ID_77bd';
const BOUNDARY = '----subdeck-e2e-asr-boundary-42';

const VIDEO_BYTES = Buffer.concat([Buffer.from(VIDEO_MARKER), Buffer.alloc(2048, 0x5a)]);
const AUDIO_BYTES = Buffer.alloc(512, 0x33);

type FakeServer = Awaited<ReturnType<typeof startFakeServer>>;
type UpstreamRequestEntry = Record<string, unknown>;
type SlowAsrResponse = { status: number; text: string };
type RawMultipartPart = { headers: string[]; body: Buffer | string };
type EndpointSpec = { type: string; path: string; method: string };
type UsageScope = { scopeId: number };
type ApiOptions = { method?: string; body?: unknown };
type GatewayOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  rawBody?: Buffer<ArrayBuffer> | string;
  contentType?: string;
};
type RawWithOptions = { close?: boolean; preamble?: string; epilogue?: string };
type RawWith = (boundary: string, options?: RawWithOptions) => Buffer<ArrayBuffer>;

function buildWav(seconds: number, sampleRate = 8000) {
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

function buildMultipartAudio(wav: Buffer, model = 'asr-model') {
  return Buffer.concat([
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n`,
    ),
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="sample.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
    ),
    wav,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}

function buildMultipartWithModels(models: string[], wav: Buffer) {
  const parts = [];
  for (const model of models) {
    parts.push(
      Buffer.from(
        `--${BOUNDARY}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n`,
      ),
    );
  }
  parts.push(
    Buffer.from(
      `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="sample.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
    ),
  );
  parts.push(wav);
  parts.push(Buffer.from(`\r\n--${BOUNDARY}--\r\n`));
  return Buffer.concat(parts);
}

function buildRawMultipart(parts: RawMultipartPart[]) {
  const chunks = [];
  for (const part of parts) {
    chunks.push(Buffer.from(`--${BOUNDARY}\r\n${part.headers.join('\r\n')}\r\n\r\n`));
    chunks.push(Buffer.isBuffer(part.body) ? part.body : Buffer.from(String(part.body)));
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  return Buffer.concat(chunks);
}

/** 取上游 multipart 中 model 文本字段的值。 */
function upstreamModelValue(rawBody: Buffer) {
  const part = rawBody.indexOf(Buffer.from('name="model"'));
  if (part < 0) return null;
  const start = rawBody.indexOf('\r\n\r\n', part) + 4;
  return rawBody.toString('utf8', start, rawBody.indexOf('\r\n', start));
}

/** 打开一个只发送了部分 body 的 ASR 上传，返回 finish/abort 控制器。 */
function openSlowAsr(rawBody: Buffer, splitAt: number, slug = 'nonchat-speech') {
  const port = new URL(base).port;
  let req: http.ClientRequest;
  const response = new Promise<SlowAsrResponse>((resolve, reject) => {
    req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: `/ai/${slug}/v1/audio/transcriptions`,
        method: 'POST',
        // 每个慢速上传独占连接，避免全局 keep-alive agent 复用半关闭 socket 造成挂起。
        agent: false,
        headers: {
          ...auth,
          'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
          'content-length': String(rawBody.length),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          assert.ok(res.statusCode);
          resolve({
            status: res.statusCode,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.setTimeout(10_000, () => req.destroy(new Error('slow ASR request timeout')));
    req.on('error', reject);
    req.write(rawBody.subarray(0, splitAt));
    req.flushHeaders();
  });
  return {
    finish: () => {
      req.end(rawBody.subarray(splitAt));
      return response;
    },
    wait: (timeoutMs = 5_000): Promise<SlowAsrResponse> =>
      Promise.race([
        response,
        new Promise<SlowAsrResponse>((_, reject) =>
          setTimeout(() => reject(new Error('等待响应超时')), timeoutMs).unref(),
        ),
      ]),
    abort: () => {
      req.destroy();
      return response.catch((): null => null);
    },
  };
}

let mock: FakeServer;
let child: ChildProcess | null = null;
let base = '';
let cookie = '';
let serverLog = '';
const ids: Record<string, number> = {};
let videoToken = '';
// 慢 Azure 上游连接关闭时 resolve：用于确认客户端断开后网关确实取消了上游。
let slowAzureUpstreamClosedResolve: (() => void) | null = null;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function waitForServer(timeoutMs = 30_000) {
  const running = child;
  assert.ok(running);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (running.exitCode !== null) {
      throw new Error(`临时服务提前退出（${running.exitCode}）：\n${serverLog}`);
    }
    try {
      const response = await fetch(`${base}/api/v1/auth/me`);
      if (response.ok) return;
    } catch {
      /* 尚未就绪 */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`临时服务未就绪：\n${serverLog}`);
}

async function api(pathname: string, { method = 'GET', body }: ApiOptions = {}) {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let json;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { response, text, json };
}

async function gateway(
  slug: string,
  pathname: string,
  { method = 'POST', headers = {}, body, rawBody, contentType }: GatewayOptions = {},
) {
  const finalHeaders: Record<string, string> = { ...headers };
  if (body !== undefined) finalHeaders['content-type'] = 'application/json';
  if (contentType) finalHeaders['content-type'] = contentType;
  const response = await fetch(`${base}/ai/${slug}${pathname}`, {
    method,
    headers: finalHeaders,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  });
  const buffer = Buffer.from(await response.arrayBuffer());
  let json;
  try {
    json = buffer.length ? JSON.parse(buffer.toString('utf8')) : null;
  } catch {
    json = null;
  }
  return { response, buffer, text: buffer.toString('utf8'), json };
}

function handleNonChatUpstream(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: string,
  entry: UpstreamRequestEntry,
) {
  assert.ok(req.url);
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
  // Azure 走 deployment URL；快路径直接返回完整音频，慢路径分块发送用于验证断开取消。
  if (req.url.startsWith('/openai/deployments/azure-deploy/audio/speech?')) {
    res.writeHead(200, {
      'content-type': 'audio/mpeg',
      'content-length': String(AUDIO_BYTES.length),
    });
    res.end(AUDIO_BYTES);
    return;
  }
  handleNonChatUpstreamSlowAzure(req, res, body, entry);
}

function handleNonChatUpstreamSlowAzure(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: string,
  entry: UpstreamRequestEntry,
) {
  assert.ok(req.url);
  if (req.url.startsWith('/openai/deployments/azure-slow/audio/speech?')) {
    let timer: NodeJS.Timeout | null = null;
    let sent = 0;
    const finish = () => {
      if (timer) clearInterval(timer);
      timer = null;
      slowAzureUpstreamClosedResolve?.();
      slowAzureUpstreamClosedResolve = null;
    };
    res.writeHead(200, {
      'content-type': 'audio/mpeg',
      'content-length': String(AUDIO_BYTES.length * 4),
    });
    res.on('close', finish);
    res.on('error', finish);
    timer = setInterval(() => {
      if (res.destroyed || res.writableEnded) {
        finish();
        return;
      }
      res.write(AUDIO_BYTES);
      sent += 1;
      if (sent >= 4) {
        finish();
        res.end();
      }
    }, 40);
    return;
  }
  handleNonChatUpstreamMedia(req, res, body, entry);
}

function handleNonChatUpstreamMedia(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  body: string,
  entry: UpstreamRequestEntry,
) {
  if (req.url === '/v1/audio/transcriptions' && req.method === 'POST') {
    const headers = entry.headers;
    assert.ok(headers && typeof headers === 'object');
    const contentType = 'content-type' in headers ? headers['content-type'] : undefined;
    assert.ok(typeof contentType === 'string');
    assert.match(contentType, /^multipart\/form-data; boundary=/i);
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
  handleNonChatUpstreamChat(req, res);
}

function handleNonChatUpstreamChat(req: http.IncomingMessage, res: http.ServerResponse) {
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
  // 火山 v1 错误体回显组合 Key 的第二段 token 与鉴权头形态，用于公开入口脱敏回归。
  if (req.url === '/api/v1/tts' && req.method === 'POST') {
    sendJson(res, 401, {
      error: 'invalid token: token-test',
      echo: 'Authorization: Bearer;token-test x-api-access-key: token-test app.token: token-test',
      hint: 'appid-test',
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
}

async function startNonChatHttpServer() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  child = spawn(process.execPath, ['--no-warnings', 'dist/server.js'], {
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
  assert.ok(child.stdout);
  assert.ok(child.stderr);
  child.stdout.on('data', (chunk) => {
    serverLog += chunk;
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk;
  });
  await waitForServer();

  const setup = await api('/api/v1/auth/setup', {
    method: 'POST',
    body: { username: 'nonchattest', password: 'non-chat-http-password-123' },
  });
  assert.equal(setup.response.status, 201, setup.text);
  cookie = setup.response.headers
    .getSetCookie()
    .map((item) => item.split(';')[0])
    .join('; ');
  assert.ok(cookie);
}

async function createResource(
  key: string,
  modelType: string,
  model: string,
  endpoints: EndpointSpec[],
  extraAi: Record<string, unknown> = {},
) {
  const created = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: `非对话 ${key}`,
      slug: `nonchat-res-${key}`,
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        modelType,
        baseUrl: mock.url,
        model,
        auth: 'bearer',
        apiKey: UPSTREAM_KEY,
        endpoints,
        ...extraAi,
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
  ids[key] = created.json.data.resource.id;
  return created.json.data.resource;
}

/* TTS 资源级配置通过保存 API 提交（P0-5）；旧资源兼容在专用测试中用 DB 构造。 */
async function createNonChatResources() {
  await createResource('embedding', 'embedding', 'embedding-model', [
    { type: 'embeddings', path: '/v1/embeddings', method: 'POST' },
  ]);
  await createResource('rerank', 'rerank', 'rerank-model', [
    { type: 'jina-rerank', path: '/v1/rerank', method: 'POST' },
  ]);
  await createResource(
    'tts',
    'tts',
    'tts-model',
    [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    { typeConfig: { provider: 'openai', defaultVoice: 'alloy' } },
  );
  await createResource(
    'asr',
    'asr',
    'asr-model',
    [{ type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' }],
    { models: [{ model: 'asr-model', mappings: ['asr-model', 'asr-public'], type: 'asr' }] },
  );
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
  await createResource(
    'azure',
    'tts',
    'azure-deploy',
    [
      {
        type: 'audio-speech',
        path: '/openai/deployments/azure-deploy/audio/speech',
        method: 'POST',
      },
    ],
    { typeConfig: { provider: 'azure', defaultVoice: 'alloy' } },
  );
  await createResource(
    'azureslow',
    'tts',
    'azure-slow',
    [{ type: 'audio-speech', path: '/openai/deployments/azure-slow/audio/speech', method: 'POST' }],
    { typeConfig: { provider: 'azure', defaultVoice: 'alloy' } },
  );
}

async function createNonChatVolcResource() {
  // 火山 v1 组合 Key：对外契约是 appid|access_token，公开错误体只能出现脱敏后的内容。
  const volcTts = await api('/api/v1/resources', {
    method: 'POST',
    body: {
      name: '非对话 volc 脱敏',
      slug: 'nonchat-volc-redact',
      kind: 'ai_model',
      enabled: true,
      ai: {
        protocol: 'openai',
        modelType: 'tts',
        baseUrl: mock.url,
        model: 'volc-v1-model',
        auth: 'bearer',
        apiKey: 'appid-test|token-test',
        endpoints: [{ type: 'audio-speech', path: '/api/v1/tts', method: 'POST' }],
        typeConfig: {
          provider: 'volcengine-v1',
          defaultVoice: 'zh_male_custom_bigtts',
          format: 'mp3',
          sampleRate: 24000,
          cluster: 'volcano_tts',
        },
      },
    },
  });
  assert.equal(volcTts.response.status, 201, volcTts.text);
  ids.volcTts = volcTts.json.data.resource.id;
}

function nonChatTarget(resourceId: number, model: string, type: string) {
  return { resourceId, model, type };
}

async function createNonChatAggregate(
  slug: string,
  targets: Array<{ resourceId: number; model: string; type: string }>,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const created = await api('/api/v1/aggregates', {
    method: 'POST',
    body: {
      name: slug,
      slug,
      kind: 'ai',
      enabled,
      accessToken: TOKEN,
      config: {
        mode: 'primary_backup',
        targets: targets.map((item) => ({
          ...item,
          mapping: item.model,
          priority: 10,
          weight: 10,
        })),
      },
    },
  });
  assert.equal(created.response.status, 201, created.text);
  return created.json.data.aggregate;
}

async function createNonChatAggregates() {
  const createAggregate = createNonChatAggregate;
  const embedding = nonChatTarget(ids.embedding, 'embedding-model', 'embedding');
  await createAggregate('nonchat-embedding', [embedding]);
  await createAggregate('nonchat-rerank', [nonChatTarget(ids.rerank, 'rerank-model', 'rerank')]);
  await createAggregate('nonchat-speech', [
    nonChatTarget(ids.tts, 'tts-model', 'tts'),
    nonChatTarget(ids.asr, 'asr-model', 'asr'),
  ]);
  await createAggregate('nonchat-volc-speech', [
    nonChatTarget(ids.volcTts, 'volc-v1-model', 'tts'),
  ]);
  await createAggregate('nonchat-image', [nonChatTarget(ids.image, 'image-model', 'image')]);
  await createAggregate('nonchat-moderation', [
    nonChatTarget(ids.moderation, 'moderation-model', 'moderation'),
  ]);
  await createAggregate('nonchat-video', [nonChatTarget(ids.video, 'video-model', 'video')]);
  await createAggregate('nonchat-chat', [nonChatTarget(ids.chat, 'chat-model', 'chat')]);
  // Azure 成功/断开用例：配置预算后聚合才会出现在用量报表里，便于核对 characters 计费。
  const azureAgg = await createAggregate('nonchat-azure-speech', [
    nonChatTarget(ids.azure, 'azure-deploy', 'tts'),
  ]);
  const azureSlowAgg = await createAggregate('nonchat-azure-slow-speech', [
    nonChatTarget(ids.azureslow, 'azure-slow', 'tts'),
  ]);
  ids.azureAgg = azureAgg.id;
  ids.azureSlowAgg = azureSlowAgg.id;
  for (const agg of [azureAgg, azureSlowAgg]) {
    const saved = await api(`/api/v1/aggregates/${agg.id}/ai-budget`, {
      method: 'PUT',
      body: { budget: { enabled: true, dailyTokens: 1 } },
    });
    assert.equal(saved.response.status, 200, saved.text);
  }
  await createAggregate('nonchat-disabled', [embedding], { enabled: false });
  const budget = await createAggregate('nonchat-budget', [embedding]);
  const saved = await api(`/api/v1/aggregates/${budget.id}/ai-budget`, {
    method: 'PUT',
    body: { budget: { enabled: true, dailyTokens: 1 } },
  });
  assert.equal(saved.response.status, 200, saved.text);
}

test.before(async () => {
  mock = await startFakeServer(handleNonChatUpstream);
  await startNonChatHttpServer();
  await createNonChatResources();
  await createNonChatVolcResource();
  await createNonChatAggregates();
});

test.after(async () => {
  const running = child;
  if (running && running.exitCode === null) {
    running.kill('SIGTERM');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      running.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
    if (running.exitCode === null) running.kill('SIGKILL');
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
  assert.ok(upstream);
  assert.equal(upstream.headers.authorization, `Bearer ${UPSTREAM_KEY}`);
});

test('非对话入口主备：未知 model 名称仍按 targets 顺序路由', async () => {
  const baseline = mock.requests.length;
  const unknown = await gateway('nonchat-embedding', '/v1/embeddings', {
    headers: auth,
    body: { model: 'not-in-any-mapping', input: '你好' },
  });
  assert.equal(unknown.response.status, 200, unknown.text);
  assert.deepEqual(unknown.json.data[0].embedding, [0.1, 0.2]);
  assert.equal(mock.requests.length, baseline + 1, '未知名称不再被 404 拦截');
  const upstream = mock.requests.at(-1);
  assert.ok(upstream);
  assert.equal(upstream.url, '/v1/embeddings');
  assert.equal(JSON.parse(upstream.body).model, 'embedding-model', '上游使用命中行的上游模型名');
});

test('azure TTS：完整音频成功后计费一次，客户端断开 0 计费且取消上游', async () => {
  const ok = await gateway('nonchat-azure-speech', '/v1/audio/speech', {
    headers: auth,
    body: { model: 'azure-deploy', input: '你好', voice: 'alloy' },
  });
  assert.equal(ok.response.status, 200, ok.text);
  assert.equal(ok.response.headers.get('content-type'), 'audio/mpeg');
  assert.equal(ok.response.headers.get('content-length'), String(AUDIO_BYTES.length));
  assert.equal(ok.response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(ok.buffer, AUDIO_BYTES);

  const usage = await api('/api/v1/ai/usage?scope=aggregate&period=day');
  assert.equal(usage.response.status, 200, usage.text);
  const billing = usage.json.data.find((item: UsageScope) => item.scopeId === ids.azureAgg);
  assert.ok(billing, 'azure 聚合应出现在用量报表');
  assert.equal(billing.characters, 2);
  assert.equal(billing.requests, 1);

  // 客户端断开：先等网关取消慢上游，再核对断开请求产生 0 计费。
  const closed = new Promise<void>((resolve) => {
    slowAzureUpstreamClosedResolve = resolve;
  });
  const port = new URL(base).port;
  await new Promise<void>((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        path: '/ai/nonchat-azure-slow-speech/v1/audio/speech',
        method: 'POST',
        agent: false,
        headers: { ...auth, 'content-type': 'application/json' },
      },
      (res) => {
        res.resume();
        res.on('end', resolve);
      },
    );
    req.on('error', () => resolve());
    req.end(JSON.stringify({ model: 'azure-slow', input: '你好', voice: 'alloy' }));
    setTimeout(() => req.destroy(), 80);
  });
  await Promise.race([
    closed,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error('客户端断开后上游连接未取消')), 3000),
    ),
  ]);
  const after = await api('/api/v1/ai/usage?scope=aggregate&period=day');
  const slowBilling = after.json.data.find((item: UsageScope) => item.scopeId === ids.azureSlowAgg);
  assert.ok(slowBilling, '慢 azure 聚合应出现在用量报表');
  assert.equal(slowBilling.characters, 0);
  assert.equal(slowBilling.requests, 0);
});

test('ASR/C1-A4：解析后重建 multipart 转发送达上游，字段与文件语义等价，响应 JSON 透传', async () => {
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
  assert.ok(upstream);
  assert.equal(upstream.url, '/v1/audio/transcriptions');
  const upstreamContentType = upstream.headers['content-type'];
  assert.ok(typeof upstreamContentType === 'string');
  assert.match(upstreamContentType, /^multipart\/form-data; boundary=/i);
  assert.equal(upstreamModelValue(upstream.rawBody), 'asr-model');
  assert.ok(upstream.rawBody.includes(wav));
  const rebuiltText = upstream.rawBody.toString('latin1');
  assert.match(
    rebuiltText,
    /name="file"; filename="sample.wav"\r\nContent-Type: audio\/wav\r\n\r\n/,
  );
  assert.match(rebuiltText, /name="model"\r\n\r\nasr-model\r\n/);
  assert.equal(rebuiltText.includes('asr-public'), false);
});

test('ASR：first 策略把客户端 model 改写为选中上游模型，重复 model 400', async () => {
  const baseline = mock.requests.length;
  const wav = buildWav(1);
  const rewritten = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
    headers: auth,
    rawBody: buildMultipartAudio(wav, 'asr-public'),
    contentType: `multipart/form-data; boundary=${BOUNDARY}`,
  });
  assert.equal(rewritten.response.status, 200, rewritten.text);
  assert.equal(mock.requests.length, baseline + 1);
  const upstream = mock.requests.at(-1);
  assert.ok(upstream);
  const upstreamContentType = upstream.headers['content-type'];
  assert.ok(typeof upstreamContentType === 'string');
  assert.match(upstreamContentType, /^multipart\/form-data; boundary=/i);
  assert.ok(!upstream.rawBody.includes(Buffer.from('asr-public')));
  assert.equal(upstreamModelValue(upstream.rawBody), 'asr-model');

  const duplicateBaseline = mock.requests.length;
  const duplicate = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
    headers: auth,
    rawBody: buildMultipartWithModels(['asr-model', 'other-model'], wav),
    contentType: `multipart/form-data; boundary=${BOUNDARY}`,
  });
  assert.equal(duplicate.response.status, 400, duplicate.text);
  assert.match(duplicate.json.error.message, /model 字段重复/);
  assert.equal(mock.requests.length, duplicateBaseline, '重复 model 不得触达上游');
});

test('ASR：HTTP 层头块歧义不能绕过 model 改写，省略 model 时由网关注入', async () => {
  const wav = buildWav(1);
  const filePart = {
    headers: [
      'Content-Disposition: form-data; name="file"; filename="sample.wav"',
      'Content-Type: audio/wav',
    ],
    body: wav,
  };

  const baseline = mock.requests.length;
  const attacked = buildRawMultipart([
    {
      headers: ['Content-Disposition: form-data; name="model"', 'X-Note: filename="evil"'],
      body: 'asr-public',
    },
    filePart,
  ]);
  const rewritten = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
    headers: auth,
    rawBody: attacked,
    contentType: `multipart/form-data; boundary=${BOUNDARY}`,
  });
  assert.equal(rewritten.response.status, 200, rewritten.text);
  assert.equal(mock.requests.length, baseline + 1);
  const upstream = mock.requests.at(-1);
  assert.ok(upstream);
  assert.equal(upstreamModelValue(upstream.rawBody), 'asr-model');
  assert.ok(!upstream.rawBody.includes(Buffer.from('asr-public')));
  assert.ok(upstream.rawBody.includes(AUDIO_MARKER));

  const injected = buildRawMultipart([
    { headers: ['Content-Disposition: form-data; name="language"'], body: 'zh' },
    filePart,
  ]);
  const injectedResult = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
    headers: auth,
    rawBody: injected,
    contentType: `multipart/form-data; boundary=${BOUNDARY}`,
  });
  assert.equal(injectedResult.response.status, 200, injectedResult.text);
  const lastUpstream = mock.requests.at(-1);
  assert.ok(lastUpstream);
  assert.equal(upstreamModelValue(lastUpstream.rawBody), 'asr-model');

  const bad = buildRawMultipart([
    { headers: ['Content-Disposition: form-data; name = "model"'], body: 'asr-model' },
    filePart,
  ]);
  const badResult = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
    headers: auth,
    rawBody: bad,
    contentType: `multipart/form-data; boundary=${BOUNDARY}`,
  });
  // @fastify/multipart 对歧义头更宽松：接受解析，但 model 仍必须被改写。
  assert.equal(badResult.response.status, 200, badResult.text);
  const badUpstream = mock.requests.at(-1);
  assert.ok(badUpstream);
  assert.equal(upstreamModelValue(badUpstream.rawBody), 'asr-model');
});

async function expectAcceptedAsrContentTypes(cases: Array<[string, string, Buffer<ArrayBuffer>]>) {
  for (const [label, contentType, rawBody] of cases) {
    const baseline = mock.requests.length;
    const result = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
      headers: auth,
      rawBody,
      contentType,
    });
    assert.equal(result.response.status, 200, `${label}: ${result.text}`);
    assert.equal(mock.requests.length, baseline + 1, `${label} 应触达上游`);
    const lastUpstream = mock.requests.at(-1);
    assert.ok(lastUpstream);
    assert.equal(upstreamModelValue(lastUpstream.rawBody), 'asr-model', label);
  }
}

async function expectRejectedAsrContentTypes(
  cases: Array<[string, string, Buffer<ArrayBuffer>, number]>,
) {
  for (const [label, contentType, rawBody, status] of cases) {
    const baseline = mock.requests.length;
    const result = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
      headers: auth,
      rawBody,
      contentType,
    });
    assert.equal(result.response.status, status, `${label}: ${result.text}`);
    assert.equal(mock.requests.length, baseline, `${label} 不得触达上游`);
  }
}

async function runAsrContentTypeCases(rawWith: RawWith) {
  await expectAcceptedAsrContentTypes([
    [
      'xboundary 误导',
      `multipart/form-data; xboundary=EVIL; boundary=${BOUNDARY}`,
      rawWith(BOUNDARY),
    ],
    [
      '引号内嵌 boundary',
      `multipart/form-data; note="boundary=EVIL"; boundary=${BOUNDARY}`,
      rawWith(BOUNDARY),
    ],
    [
      '重复 boundary',
      `multipart/form-data; boundary=${BOUNDARY}; boundary=EVIL`,
      rawWith(BOUNDARY),
    ],
    [
      'preamble',
      `multipart/form-data; boundary=${BOUNDARY}`,
      rawWith(BOUNDARY, { preamble: 'preamble\r\n' }),
    ],
    [
      'epilogue',
      `multipart/form-data; boundary=${BOUNDARY}`,
      rawWith(BOUNDARY, { epilogue: 'junk' }),
    ],
  ]);
  await expectRejectedAsrContentTypes([
    ['媒体类型前缀', `multipart/form-datax; boundary=${BOUNDARY}`, rawWith(BOUNDARY), 415],
    [
      'body boundary 不一致',
      `multipart/form-data; boundary=${BOUNDARY}`,
      rawWith('----subdeck-evil-boundary'),
      400,
    ],
    [
      '缺结束 boundary',
      `multipart/form-data; boundary=${BOUNDARY}`,
      rawWith(BOUNDARY, { close: false }),
      400,
    ],
  ]);
}

async function runAsrCanonicalContentTypeCase(rawWith: RawWith) {
  const baseline = mock.requests.length;
  const ok = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
    headers: auth,
    rawBody: rawWith(BOUNDARY),
    contentType: `Multipart/Form-Data; Boundary="${BOUNDARY}"; charset=utf-8`,
  });
  assert.equal(ok.response.status, 200, ok.text);
  assert.equal(mock.requests.length, baseline + 1);
  const upstream = mock.requests.at(-1);
  assert.ok(upstream);
  const upstreamContentType = upstream.headers['content-type'];
  assert.ok(typeof upstreamContentType === 'string');
  assert.match(upstreamContentType, /^multipart\/form-data; boundary=/i);
  assert.equal(upstreamModelValue(upstream.rawBody), 'asr-model');
  assert.ok(!upstream.rawBody.includes(Buffer.from('asr-public')));
  assert.ok(upstream.rawBody.includes(AUDIO_MARKER));
}

test('ASR：Content-Type 变体不绕过 model 改写，非法类型/边界失败', async () => {
  const wav = buildWav(1);
  const rawWith = (
    boundary: string,
    { close = true, preamble = '', epilogue = '' }: RawWithOptions = {},
  ) =>
    Buffer.concat([
      Buffer.from(preamble),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\nasr-public\r\n`,
      ),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample.wav"\r\nContent-Type: audio/wav\r\n\r\n`,
      ),
      wav,
      Buffer.from(close ? `\r\n--${boundary}--\r\n` : '\r\n'),
      Buffer.from(epilogue),
    ]);

  await runAsrContentTypeCases(rawWith);
  await runAsrCanonicalContentTypeCase(rawWith);
});

test('ASR/C1-A4：25MB 以内请求体解析后重建转发成功（音频字节与字段语义等价）', async () => {
  const baseline = mock.requests.length;
  const wav = buildWav(800, 16000);
  const rawBody = buildMultipartAudio(wav, 'asr-model');
  assert.ok(rawBody.length <= 25 * 1024 * 1024, `请求体应不超过 25MB：${rawBody.length}`);
  const result = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
    headers: auth,
    rawBody,
    contentType: `multipart/form-data; boundary=${BOUNDARY}`,
  });
  assert.equal(result.response.status, 200, result.text);
  assert.equal(mock.requests.length, baseline + 1);
  const upstream = mock.requests.at(-1);
  assert.ok(upstream);
  assert.ok(upstream.rawBody.includes(wav));
  assert.equal(upstreamModelValue(upstream.rawBody), 'asr-model');
  const upstreamContentType = upstream.headers['content-type'];
  assert.ok(typeof upstreamContentType === 'string');
  assert.match(upstreamContentType, /^multipart\/form-data; boundary=/i);
  assert.equal(upstreamModelValue(upstream.rawBody), 'asr-model');
  const rebuiltText = upstream.rawBody.toString('latin1');
  assert.match(
    rebuiltText,
    /name="file"; filename="sample.wav"\r\nContent-Type: audio\/wav\r\n\r\n/,
  );
});

test('ASR：并发准入满时第三个上传可读 503，释放后恢复', async () => {
  const rawBody = buildMultipartAudio(buildWav(1), 'asr-model');
  const slowA = openSlowAsr(rawBody, 128);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const slowB = openSlowAsr(rawBody, 128);
  await new Promise((resolve) => setTimeout(resolve, 200));
  try {
    let rejected = null;
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const probe = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
        headers: auth,
        rawBody: buildMultipartAudio(buildWav(0.2), 'asr-model'),
        contentType: `multipart/form-data; boundary=${BOUNDARY}`,
      });
      if (probe.response.status === 503) {
        rejected = probe;
        break;
      }
      assert.equal(probe.response.status, 200, probe.text);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(rejected, '两个慢速上传占满名额后第三个请求应被拒绝');
    assert.equal(rejected.json.error.code, 'asr_capacity_exceeded');
    assert.equal(rejected.response.headers.get('retry-after'), '2');

    const [finishedA, finishedB] = await Promise.all([slowA.finish(), slowB.finish()]);
    assert.equal(finishedA.status, 200, finishedA.text);
    assert.equal(finishedB.status, 200, finishedB.text);

    const recovered = await gateway('nonchat-speech', '/v1/audio/transcriptions', {
      headers: auth,
      rawBody: buildMultipartAudio(buildWav(0.2), 'asr-model'),
      contentType: `multipart/form-data; boundary=${BOUNDARY}`,
    });
    assert.equal(recovered.response.status, 200, recovered.text);
  } finally {
    // 断言失败时也要关闭慢速连接，避免残留 socket / 未处理的超时拒绝。
    slowA.abort();
    slowB.abort();
  }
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
        path: '/ai/nonchat-speech/v1/audio/transcriptions',
        method: 'POST',
        agent: false,
        headers: {
          ...auth,
          'content-type': `multipart/form-data; boundary=${BOUNDARY}`,
          'content-length': String(25 * 1024 * 1024 + 1),
        },
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode));
      },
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
  assert.match(videoToken, /^eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  for (const key of ['url', 'content_url', 'video_url']) {
    assert.equal(
      created.json[key],
      `/ai/nonchat-video/v1/videos/${encodeURIComponent(videoToken)}/content`,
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
    `/ai/nonchat-video/v1/videos/${encodeURIComponent(videoToken)}/content`,
  );

  const content = await gateway(
    'nonchat-video',
    `/v1/videos/${encodeURIComponent(videoToken)}/content`,
    {
      method: 'GET',
      headers: auth,
    },
  );
  assert.equal(content.response.status, 200, content.text);
  assert.equal(content.response.headers.get('content-type'), 'video/mp4');
  assert.deepEqual(content.buffer, VIDEO_BYTES);

  const upstream = mock.requests.filter(
    (entry) => typeof entry.url === 'string' && entry.url.startsWith('/v1/videos'),
  );
  assert.deepEqual(
    upstream.map((entry) => `${entry.method} ${entry.url}`),
    [
      'POST /v1/videos',
      'GET /v1/videos/upstream-video-e2e',
      'GET /v1/videos/upstream-video-e2e/content',
    ],
  );
});

test('视频：HEAD/篡改 ID/未知路径/方法错误的状态与 Allow 头', async () => {
  const baseline = mock.requests.length;
  const head = await fetch(
    `${base}/ai/nonchat-video/v1/videos/${encodeURIComponent(videoToken)}/content`,
    { method: 'HEAD', headers: auth },
  );
  assert.equal(head.status, 405);
  assert.equal(head.headers.get('allow'), 'GET, OPTIONS');

  const postQuery = await fetch(
    `${base}/ai/nonchat-video/v1/videos/${encodeURIComponent(videoToken)}`,
    { method: 'POST', headers: auth },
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
  const unknownContentType = unknown.response.headers.get('content-type');
  assert.ok(unknownContentType);
  assert.match(unknownContentType, /application\/json/);
  assert.ok(unknown.json.error);
});

test('鉴权、停用聚合、OPTIONS 与模型列表字段', async () => {
  const noAuth = await gateway('nonchat-embedding', '/v1/embeddings', {
    body: { model: 'embedding-model', input: 'x' },
  });
  assert.equal(noAuth.response.status, 401);

  const disabled = await fetch(`${base}/ai/nonchat-disabled/v1/embeddings`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'embedding-model', input: 'x' }),
  });
  assert.equal(disabled.status, 404);

  const options = await fetch(`${base}/ai/nonchat-embedding/v1/embeddings`, {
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

test('ASR：预算准入在读取 body 之前，超预算大文件上传直接 429 且不占内存', async () => {
  // 只发送 64 字节，声明 20MB；若预算检查发生在读取 body 之后，这里会一直等待。
  const declared = 20 * 1024 * 1024;
  const slow = openSlowAsr(Buffer.alloc(declared), 64, 'nonchat-budget');
  try {
    const result = await slow.wait(3_000);
    assert.equal(result.status, 429, result.text);
    assert.match(result.text, /ai_budget_exceeded/);
  } finally {
    await slow.abort();
  }
});

test('旧对话入口回归：/v1/chat/completions 与 /v1/messages 仍可用', async () => {
  const openai = await gateway('nonchat-chat', '/v1/chat/completions', {
    headers: auth,
    body: { model: 'chat-model', messages: [{ role: 'user', content: 'hi' }] },
  });
  assert.equal(openai.response.status, 200, openai.text);
  assert.equal(openai.json.choices[0].message.content, 'pong');

  const anthropic = await fetch(`${base}/ai/nonchat-chat/v1/messages`, {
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

test('AC-10/H-1：公开 TTS 入口不泄露组合 Key 的 token 与 appid', async () => {
  const result = await gateway('nonchat-volc-speech', '/v1/audio/speech', {
    headers: auth,
    body: { model: 'volc-v1-model', input: 'hi', response_format: 'mp3' },
  });
  assert.equal(result.response.status, 502, result.text);
  assert.equal(result.json?.error?.message?.includes('token-test'), false, result.text);
  assert.equal(result.json?.error?.message?.includes('appid-test'), false, result.text);
  // 公开网关统一错误体不带 detail，因此也不再出现脱敏占位符。
  assert.equal(result.json?.error?.detail, undefined);
  assert.equal(result.text.includes('token-test'), false);
  assert.equal(result.text.includes('appid-test'), false);
});

test('隐私：日志与数据库不落上游 Key、音频/视频字节、转写与声纹', async () => {
  const logs = await api('/api/v1/logs/access?kind=ai&range=24h&pageSize=100');
  assert.equal(logs.response.status, 200, logs.text);
  const serialized = logs.text;
  for (const secret of [
    UPSTREAM_KEY,
    AUDIO_MARKER,
    VIDEO_MARKER,
    TRANSCRIPT_MARKER,
    SPEAKER_MARKER,
    'token-test',
    'appid-test',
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
      'token-test',
      'appid-test',
    ]) {
      assert.ok(!bytes.includes(Buffer.from(secret)), `${name} 泄漏 ${secret}`);
    }
  }
});

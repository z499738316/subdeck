import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-speech-'));
process.env.DATA_DIR = dataDir;

const {
  AiUpstreamError,
  MAX_ASR_BODY_BYTES,
  MAX_ASR_CONCURRENT,
  MAX_ASR_INFLIGHT_BYTES,
  acquireAsrCapacity,
  asrCapacityState,
  buildSilentWav,
  estimateMp3Seconds,
  estimateWavSeconds,
  extractMultipartFields,
  extractMultipartFileBuffer,
  handleAudioSpeechRequest,
  handleAudioTranscriptionRequest,
  multipartBoundary,
  multipartFieldValues,
  parseMultipartContentType,
  resetAiGatewayState,
} = await import('../src/modules/ai-gateway/service.js');
const { db, findResourceById, insertResource } = await import('../src/db.js');
const { createUpstreamKey } = await import('../src/modules/ai-gateway/upstream-keys.js');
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
function addResource({
  modelType,
  model,
  endpoints,
  models,
  typeConfig = {},
  key = 'speech-upstream-key',
  auth = 'auto',
  baseUrl = 'https://1.1.1.1',
  enabled = true,
}) {
  counter += 1;
  return insertResource({
    slug: `speech-${counter}`,
    name: `语音 ${counter}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled,
    aiKeyCipher: key ? encryptSecret(key) : '',
    ai: {
      protocol: 'openai',
      modelType,
      endpoints,
      ...((models || (modelType === 'asr' && model))
        ? {
            models:
              models || [
                {
                  model,
                  mappings: [model, 'client-claimed-model', 'client-model'],
                  type: 'asr',
                },
              ],
          }
        : {}),
      baseUrl,
      model,
      auth,
      allowPrivate: false,
      capabilities: ['text'],
      typeConfig,
      limits: {},
    },
  });
}

function aggregate(resources, config = {}) {
  const targets = resources.flatMap((resource) => {
    const rows =
      Array.isArray(resource.ai.models) && resource.ai.models.length
        ? resource.ai.models
        : [{ model: resource.ai.model, type: resource.ai.modelType }];
    return rows.map((row) => ({
      resourceId: resource.id,
      model: row.model,
      type: row.type || resource.ai.modelType,
      priority: 10,
      weight: 10,
    }));
  });
  return {
    id: 800 + counter,
    name: '语音聚合',
    slug: 'speech-gw',
    kind: 'ai',
    enabled: true,
    config: { mode: 'primary_backup', targets, scene: 'all', ...config },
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

function ttsResource(typeConfig = {}) {
  return addResource({
    modelType: 'tts',
    model: 'qwen3-tts-flash',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig: { provider: 'openai', ...typeConfig },
  });
}

test('TTS：成功只返回二进制音频，统一 content-type 与 content-length', async () => {
  const resource = ttsResource();
  const agg = aggregate([resource]);
  const audio = Buffer.alloc(1024);
  for (let index = 0; index < audio.length; index += 1) audio[index] = index % 251;
  const calls = stubFetch(() =>
    new Response(audio, {
      status: 200,
      headers: { 'content-type': 'audio/mpeg', 'content-length': String(audio.length) },
    })
  );
  const usage = [];
  const res = fakeRes();
  await handleAudioSpeechRequest({
    res,
    aggregate: agg,
    body: { model: 'qwen3-tts-flash', input: '你好，世界😀', voice: 'serena' },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://1.1.1.1/v1/audio/speech');
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'audio/mpeg');
  assert.equal(res.headers['content-length'], '1024');
  assert.equal(res.headers.location, undefined, '不得返回 302/Location');
  assert.deepEqual(Buffer.concat(res.chunks), audio);
  assert.equal(usage[0].detail.units.characters, 6);
  assert.equal(usage[0].record, true);
});

test('TTS：上游 4xx 保持状态码但响应体统一为网关 OpenAI JSON，不写音频响应', async () => {
  const resource = ttsResource();
  const agg = aggregate([resource]);
  stubFetch(() =>
    new Response(JSON.stringify({ error: { message: 'bad voice speech-upstream-key' } }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    })
  );
  const res = fakeRes();
  await assert.rejects(
    handleAudioSpeechRequest({
      res,
      aggregate: agg,
      body: { model: 'qwen3-tts-flash', input: 'hi', voice: 'alloy' },
      clientHeaders: {},
    }),
    (err) => {
      assert.ok(err instanceof AiUpstreamError, `${err.constructor.name}: ${err.message}`);
      assert.equal(err.status, 400);
      // 不透传上游原文/主机/Key，也不把 detail 交给客户端。
      assert.ok(!String(err.detail || '').includes('speech-upstream-key'));
      assert.equal(err.extra?.error, undefined, '普通上游 4xx 不额外透传错误体');
      return true;
    }
  );
  assert.equal(res.status, 0);
  assert.equal(res.chunks.length, 0);
});

test('TTS：缺少 provider 的旧资源 502 + tts_resource_needs_resave，上游 0 次、0 计费', async () => {
  const resource = addResource({
    modelType: 'tts',
    model: 'qwen3-tts-flash',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig: { defaultVoice: 'serena' },
  });
  const calls = stubFetch(() => {
    throw new Error('迁移未完成不应触达上游');
  });
  const usage = [];
  await assert.rejects(
    handleAudioSpeechRequest({
      res: fakeRes(),
      aggregate: aggregate([resource]),
      body: { model: 'qwen3-tts-flash', input: 'hi', voice: 'serena' },
      clientHeaders: {},
      onUsage: (value) => usage.push(value),
    }),
    (err) => {
      assert.ok(err instanceof HttpError);
      assert.equal(err.status, 502);
      assert.equal(err.extra?.error?.code, 'tts_resource_needs_resave');
      return true;
    }
  );
  assert.equal(calls.length, 0);
  assert.equal(usage.length, 0);
});

/** 迁移失败资源：必须 502 + tts_resource_needs_resave，且 0 次上游、0 计费。 */
async function expectTtsResaveError(resource, config = {}) {
  const calls = stubFetch(() => {
    throw new Error('迁移未完成不应触达上游');
  });
  const usage = [];
  const res = fakeRes();
  await assert.rejects(
    handleAudioSpeechRequest({
      res,
      aggregate: aggregate([resource], config),
      body: { model: resource.ai.model, input: 'hi', voice: 'alloy' },
      clientHeaders: {},
      onUsage: (value) => usage.push(value),
    }),
    (err) => {
      assert.ok(err instanceof HttpError, `${err.constructor.name}: ${err.message}`);
      assert.equal(err.status, 502, err.message);
      assert.equal(err.extra?.error?.code, 'tts_resource_needs_resave', err.message);
      assert.match(err.message, /需要重新保存配置/);
      return true;
    }
  );
  assert.equal(calls.length, 0, '失败资源不得触达上游');
  assert.equal(usage.length, 0, '失败资源不得计费');
  assert.equal(res.status, 0, '不得写出音频响应');
}

test('TTS：缺 Key 的失败资源 502 重存，而不是 503 无可用 Key', async () => {
  const resource = addResource({
    modelType: 'tts',
    model: 'qwen3-tts-no-key',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig: { provider: 'openai' },
    key: '',
  });
  await expectTtsResaveError(resource);
});

test('TTS：只有旧 volc-tts 端点的失败资源 502 重存，而不是 404 未配置模型', async () => {
  const resource = addResource({
    modelType: 'tts',
    model: 'qwen3-tts-volc-legacy',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig: { provider: 'volcengine-v3', resourceId: 'seed-tts-2.0' },
  });
  // 模拟已入库的旧单厂商数据（插入接口会归一掉 volc-tts，直接写回 models 列）。
  const legacy = { name: 'Volc', type: 'volc-tts', path: '/api/v3/tts/unidirectional', method: 'POST' };
  db.prepare('UPDATE resources SET ai_models = ? WHERE id = ?').run(
    JSON.stringify([
      {
        model: 'qwen3-tts-volc-legacy',
        mappings: ['qwen3-tts-volc-legacy'],
        enabled: true,
        type: 'tts',
        endpoints: [legacy],
      },
    ]),
    resource.id,
  );
  await expectTtsResaveError(resource);
});

test('TTS：端点为空的模型按类型默认 audio-speech 路由，不再要求重存', async () => {
  const resource = addResource({
    modelType: 'tts',
    model: 'qwen3-tts-auto-endpoint',
    endpoints: [],
    typeConfig: { provider: 'openai' },
  });
  const audio = Buffer.from([7, 8, 9]);
  const calls = stubFetch(
    () =>
      new Response(audio, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg', 'content-length': String(audio.length) },
      })
  );
  const res = fakeRes();
  await handleAudioSpeechRequest({
    res,
    aggregate: aggregate([resource]),
    body: { model: 'qwen3-tts-auto-endpoint', input: 'hi', voice: 'alloy' },
    clientHeaders: {},
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://1.1.1.1/v1/audio/speech');
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.concat(res.chunks), audio);
});

test('TTS：行端点显式缺少 audio-speech 的失败资源 502 重存，而不是 404 未配置模型', async () => {
  const resource = addResource({
    modelType: 'tts',
    model: 'qwen3-tts-no-endpoint',
    endpoints: [
      { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
    ],
    models: [
      {
        model: 'qwen3-tts-no-endpoint',
        mappings: ['qwen3-tts-no-endpoint'],
        enabled: true,
        type: 'tts',
        endpoints: [
          { name: 'Transcriptions', type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
        ],
      },
    ],
    typeConfig: { provider: 'openai' },
  });
  await expectTtsResaveError(resource);
});

test('TTS：同聚合存在健康候选时，失败资源不阻塞正常调用', async () => {
  const failed = addResource({
    modelType: 'tts',
    model: 'qwen3-tts-broken',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig: { provider: 'openai' },
    key: '',
  });
  const healthy = ttsResource();
  const audio = Buffer.from([1, 2, 3, 4]);
  const calls = stubFetch(
    () =>
      new Response(audio, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg', 'content-length': String(audio.length) },
      })
  );
  const usage = [];
  const res = fakeRes();
  await handleAudioSpeechRequest({
    res,
    aggregate: aggregate([failed, healthy]),
    body: { model: 'qwen3-tts-flash', input: 'hi', voice: 'alloy' },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });
  assert.equal(calls.length, 1, '健康候选应被调用');
  assert.equal(calls[0].url, 'https://1.1.1.1/v1/audio/speech');
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.concat(res.chunks), audio);
  assert.equal(usage.length, 1, '健康候选成功产出音频后计费一次');
});

test('TTS：normal 策略只对同名失败模型 502，健康模型仍可调用', async () => {
  const failed = addResource({
    modelType: 'tts',
    model: 'qwen3-tts-broken',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig: { provider: 'openai' },
    key: '',
  });
  const healthy = addResource({
    modelType: 'tts',
    model: 'qwen3-tts-ok',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig: { provider: 'openai' },
  });
  const agg = aggregate([failed, healthy], { strategy: 'normal' });

  const noCalls = stubFetch(() => {
    throw new Error('失败模型不应触达上游');
  });
  const usage = [];
  await assert.rejects(
    handleAudioSpeechRequest({
      res: fakeRes(),
      aggregate: agg,
      body: { model: 'qwen3-tts-broken', input: 'hi', voice: 'alloy' },
      clientHeaders: {},
      onUsage: (value) => usage.push(value),
    }),
    (err) =>
      err instanceof HttpError &&
      err.status === 502 &&
      err.extra?.error?.code === 'tts_resource_needs_resave'
  );
  assert.equal(noCalls.length, 0);
  assert.equal(usage.length, 0);

  const audio = Buffer.from([9, 8, 7]);
  const calls = stubFetch(
    () =>
      new Response(audio, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg', 'content-length': String(audio.length) },
      })
  );
  const res = fakeRes();
  await handleAudioSpeechRequest({
    res,
    aggregate: agg,
    body: { model: 'qwen3-tts-ok', input: 'hi', voice: 'alloy' },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });
  assert.equal(calls.length, 1);
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.concat(res.chunks), audio);
});

test('TTS：补全并保存后同一资源恢复 200 并计费，不再 502', async () => {
  const resource = addResource({
    modelType: 'tts',
    model: 'qwen3-tts-recover',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig: { provider: 'openai', voices: ['legacy-voice'] },
    key: '',
  });
  await expectTtsResaveError(resource);

  // 模拟编辑器 PUT 保存：提交白名单 typeConfig 并补 Key/地址。
  db.prepare(
    'UPDATE resources SET ai_type_config = ?, ai_key = ?, ai_base_url = ? WHERE id = ?'
  ).run(
    JSON.stringify({ provider: 'openai', format: 'mp3' }),
    encryptSecret('recovered-key'),
    'https://1.1.1.1',
    resource.id
  );
  // 1a：网关只读有序密钥列表；直接改 ai_key 的测试需要同步第一行。
  createUpstreamKey(resource.id, { name: '密钥 1', key: 'recovered-key' });
  const updated = findResourceById(resource.id);
  assert.equal(updated.ai.ttsResave.needed, false, '保存后重存标记必须清零');

  const audio = Buffer.from([5, 5, 5, 5]);
  const calls = stubFetch(
    () =>
      new Response(audio, {
        status: 200,
        headers: { 'content-type': 'audio/mpeg', 'content-length': String(audio.length) },
      })
  );
  const usage = [];
  const res = fakeRes();
  await handleAudioSpeechRequest({
    res,
    aggregate: aggregate([updated]),
    body: { model: 'qwen3-tts-recover', input: '你好', voice: 'alloy' },
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });
  assert.equal(calls.length, 1, '补全后应正常调用上游');
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.concat(res.chunks), audio);
  assert.equal(usage.length, 1, '完整音频后计费一次');
});

function buildMultipartAudio({ model, wav, boundary, extraFields = {} }) {
  const parts = [];
  for (const [name, value] of Object.entries({ model, ...extraFields })) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      )
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n`
    )
  );
  parts.push(wav);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

function createAsrMultipartFixture() {
  const resource = addResource({
    modelType: 'asr',
    model: 'fun-asr',
    endpoints: [
      { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
    ],
  });
  const agg = aggregate([resource]);
  const boundary = '----subdeck-test-boundary-123';
  const wav = buildSilentWav(14, 8000);
  const rawBody = buildMultipartAudio({
    model: 'fun-asr',
    wav,
    boundary,
    extraFields: { language: 'zh', response_format: 'json' },
  });
  return { agg, boundary, rawBody };
}

async function assertAsrMultipartForwarding(agg, boundary, rawBody) {
  let upstreamRaw = null;
  let upstreamContentType = '';
  const calls = stubFetch(({ init }) => {
    upstreamRaw = Buffer.from(init.body);
    upstreamContentType = init.headers['content-type'];
    return new Response(
      JSON.stringify({
        text: '你好世界',
        speakers: [{ speaker_id: 'spk-1' }],
        segments: [{ speaker_id: 'spk-1', text: '你好' }],
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  });
  const usage = [];
  const res = fakeRes();
  await handleAudioTranscriptionRequest({
    res,
    aggregate: agg,
    rawBody,
    contentType: `multipart/form-data; boundary=${boundary}`,
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });

  assert.equal(calls.length, 1);
  assert.equal(upstreamContentType, `multipart/form-data; boundary=${boundary}`);
  assert.deepEqual(upstreamRaw, rawBody);
  assert.equal(
    multipartBoundary(upstreamContentType),
    boundary,
    'boundary 必须与客户端完全一致'
  );
  assert.equal(
    extractMultipartFields(upstreamRaw, boundary, ['model', 'language']).language,
    'zh'
  );
  assert.equal(res.status, 200);
  const payload = JSON.parse(Buffer.concat(res.chunks).toString('utf8'));
  assert.equal(payload.text, '你好世界');
  assert.equal(payload.speakers[0].speaker_id, 'spk-1');
  assert.equal(Math.round(usage[0].detail.units.audio_seconds), 14);
  assert.equal(usage[0].detail.usage_estimated, undefined);
}

test('ASR：multipart boundary、原始字节与字段原样到达上游，响应 JSON 透传', async () => {
  const { agg, boundary, rawBody } = createAsrMultipartFixture();
  await assertAsrMultipartForwarding(agg, boundary, rawBody);
});

test('ASR：WAV 头可精确读时长，上游 usage.seconds 优先', () => {
  const wav = buildSilentWav(0.5, 16000);
  assert.equal(estimateWavSeconds(wav), 0.5);
  assert.equal(estimateWavSeconds(Buffer.from('not a wav')), 0);
});

function buildCbrMp3Frames(frameCount = 2) {
  // MPEG1 Layer III，128kbps，44100Hz，stereo：帧长 417 字节。
  const frame = Buffer.alloc(417);
  frame[0] = 0xff;
  frame[1] = 0xfb;
  frame[2] = 0x90;
  frame[3] = 0x00;
  return Buffer.concat(Array.from({ length: frameCount }, () => frame));
}

test('ASR：MP3 CBR 可估算时长，VBR/损坏返回 0，不按猜测计费', () => {
  const cbr = buildCbrMp3Frames(2);
  const seconds = estimateMp3Seconds(cbr);
  assert.ok(seconds > 0, 'CBR MP3 应能估算时长');
  assert.ok(
    Math.abs(seconds - (cbr.length * 8) / 128000) < 0.0001,
    'CBR 时长应按字节数 / 码率计算'
  );

  const vbr = Buffer.from(cbr);
  vbr.write('Xing', 4 + 32, 'ascii');
  assert.equal(estimateMp3Seconds(vbr), 0, 'Xing/VBR 不估算');

  assert.equal(estimateMp3Seconds(Buffer.from('not an mp3')), 0);
  assert.equal(estimateMp3Seconds(Buffer.alloc(0)), 0);
  assert.equal(estimateMp3Seconds(null), 0);

  // ID3v2 头在前的 CBR 帧同样可识别。
  const id3 = Buffer.concat([
    Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00, 0, 0, 0, 10]),
    Buffer.alloc(10),
    cbr,
  ]);
  assert.ok(estimateMp3Seconds(id3) > 0);
});

test('ASR：MP3 上传按估算时长入账；无法识别时标记估算/未知且 requests=1', async () => {
  const resource = addResource({
    modelType: 'asr',
    model: 'fun-asr',
    endpoints: [
      { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
    ],
  });
  const agg = aggregate([resource]);
  stubFetch(() =>
    new Response(JSON.stringify({ text: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  );
  const usage = [];
  const boundary = '----subdeck-mp3-boundary';
  await handleAudioTranscriptionRequest({
    res: fakeRes(),
    aggregate: agg,
    rawBody: buildMultipartAudio({
      model: 'fun-asr',
      wav: buildCbrMp3Frames(2),
      boundary,
    }),
    contentType: `multipart/form-data; boundary=${boundary}`,
    clientHeaders: {},
    onUsage: (value) => usage.push(value),
  });
  assert.ok(usage[0].detail.units.audio_seconds > 0);
  assert.equal(usage[0].detail.usage_estimated, true);
  assert.equal(usage[0].detail.units.requests, 1);
  assert.equal(usage[0].record, true);

  // 完全无法识别时：不写 audio_seconds，但 requests 仍计 1，并标记未知。
  const unknownUsage = [];
  await handleAudioTranscriptionRequest({
    res: fakeRes(),
    aggregate: agg,
    rawBody: buildMultipartAudio({
      model: 'fun-asr',
      wav: Buffer.from('unrecognized-audio-bytes'),
      boundary,
    }),
    contentType: `multipart/form-data; boundary=${boundary}`,
    clientHeaders: {},
    onUsage: (value) => unknownUsage.push(value),
  });
  assert.equal(unknownUsage[0].detail.units.audio_seconds, undefined);
  assert.equal(unknownUsage[0].detail.units.requests, 1);
  assert.equal(unknownUsage[0].detail.usage_estimated, true);
  assert.equal(unknownUsage[0].detail.cost_unknown, true);
});

test('ASR：非 multipart 415，上游 0 次', async () => {
  const resource = addResource({
    modelType: 'asr',
    model: 'fun-asr',
    endpoints: [
      { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
    ],
  });
  const calls = stubFetch(() => new Response('{}', { status: 200 }));
  await assert.rejects(
    handleAudioTranscriptionRequest({
      res: fakeRes(),
      aggregate: aggregate([resource]),
      rawBody: Buffer.from('audio'),
      contentType: 'audio/wav',
      clientHeaders: {},
    }),
    (err) => err instanceof HttpError && err.status === 415
  );
  assert.equal(calls.length, 0);
});

function buildMultipartWithModelFields({ models, wav, boundary, extraFields = {} }) {
  const parts = [];
  for (const model of models) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="model"\r\n\r\n${model}\r\n`
      )
    );
  }
  for (const [name, value] of Object.entries(extraFields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      )
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="voice.wav"\r\nContent-Type: audio/wav\r\n\r\n`
    )
  );
  parts.push(wav);
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

test('ASR：first 策略把 multipart model 改写为选中资源的上游模型，文件字节与 boundary 不变', async () => {
  const first = addResource({
    modelType: 'asr',
    model: 'fun-asr-a',
    endpoints: [
      { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
    ],
  });
  const second = addResource({
    modelType: 'asr',
    model: 'fun-asr-b',
    endpoints: [
      { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
    ],
  });
  const agg = aggregate([first, second]);
  assert.equal(agg.config.mode, 'primary_backup');
  assert.equal(agg.config.targets.length, 2);
  const boundary = '----subdeck-model-rewrite';
  const wav = buildSilentWav(2, 8000);
  const rawBody = buildMultipartWithModelFields({
    models: ['client-claimed-model'],
    wav,
    boundary,
    extraFields: { language: 'zh' },
  });
  let upstreamRaw = null;
  let upstreamContentType = '';
  const calls = stubFetch(({ init }) => {
    upstreamRaw = Buffer.from(init.body);
    upstreamContentType = init.headers['content-type'];
    return new Response(JSON.stringify({ text: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  await handleAudioTranscriptionRequest({
    res: fakeRes(),
    aggregate: agg,
    rawBody,
    contentType: `multipart/form-data; boundary=${boundary}`,
    clientHeaders: {},
  });
  assert.equal(calls.length, 1);
  assert.equal(upstreamContentType, `multipart/form-data; boundary=${boundary}`);
  assert.equal(multipartBoundary(upstreamContentType), boundary);
  const fields = extractMultipartFields(upstreamRaw, boundary, ['model', 'language']);
  assert.equal(fields.model, 'fun-asr-a');
  assert.equal(fields.language, 'zh');
  assert.ok(!upstreamRaw.includes(Buffer.from('client-claimed-model')));
  assert.deepEqual(
    extractMultipartFileBuffer(upstreamRaw, boundary),
    extractMultipartFileBuffer(rawBody, boundary),
    '音频文件字节必须原样保留'
  );
});

test('ASR：重复 model 字段 400，不触达上游', async () => {
  const resource = addResource({
    modelType: 'asr',
    model: 'fun-asr',
    endpoints: [
      { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
    ],
  });
  const calls = stubFetch(() => {
    throw new Error('重复 model 不应触达上游');
  });
  const boundary = '----subdeck-duplicate-model';
  const rawBody = buildMultipartWithModelFields({
    models: ['fun-asr', 'other-model'],
    wav: buildSilentWav(1, 8000),
    boundary,
  });
  assert.equal(multipartFieldValues(rawBody, boundary, 'model').length, 2);
  await assert.rejects(
    handleAudioTranscriptionRequest({
      res: fakeRes(),
      aggregate: aggregate([resource]),
      rawBody,
      contentType: `multipart/form-data; boundary=${boundary}`,
      clientHeaders: {},
    }),
    (err) => err instanceof HttpError && err.status === 400 && /model 字段重复/.test(err.message)
  );
  assert.equal(calls.length, 0);
});

function buildMultipartRawParts({ boundary, parts }) {
  const chunks = [];
  for (const part of parts) {
    const body = Buffer.isBuffer(part.body) ? part.body : Buffer.from(String(part.body));
    chunks.push(Buffer.from(`--${boundary}\r\n${part.headers.join('\r\n')}\r\n\r\n`));
    chunks.push(body);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(chunks);
}

function asrResource(model = 'fun-asr') {
  return addResource({
    modelType: 'asr',
    model,
    endpoints: [
      { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
    ],
  });
}

test('ASR：头块里的 X-Note filename 不影响 model 识别，仍改写为选中上游模型', async () => {
  const agg = aggregate([asrResource()]);
  const boundary = '----subdeck-header-ambiguity';
  const wav = buildSilentWav(1, 8000);
  const variants = [
    ['Content-Disposition: form-data; name="model"', 'X-Note: filename="evil"'],
    ['Content-Disposition: form-data; name="model"', 'X-Note: xfilename="evil"'],
  ];
  for (const headers of variants) {
    const rawBody = buildMultipartRawParts({
      boundary,
      parts: [
        { headers, body: 'client-claimed-model' },
        {
          headers: ['Content-Disposition: form-data; name="file"; filename="voice.wav"'],
          body: wav,
        },
      ],
    });
    let upstreamRaw = null;
    const calls = stubFetch(({ init }) => {
      upstreamRaw = Buffer.from(init.body);
      return new Response(JSON.stringify({ text: 'ok' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    await handleAudioTranscriptionRequest({
      res: fakeRes(),
      aggregate: agg,
      rawBody,
      contentType: `multipart/form-data; boundary=${boundary}`,
      clientHeaders: {},
    });
    assert.equal(calls.length, 1);
    assert.equal(extractMultipartFields(upstreamRaw, boundary, ['model']).model, 'fun-asr');
    assert.ok(!upstreamRaw.includes(Buffer.from('client-claimed-model')));
    assert.deepEqual(extractMultipartFileBuffer(upstreamRaw, boundary), wav);
  }
});

test('ASR：model 字段的空白变体/伪装文件/重复头/未知参数一律 400 且不触达上游', async () => {
  const agg = aggregate([asrResource()]);
  const boundary = '----subdeck-strict-disposition';
  const wav = buildSilentWav(1, 8000);
  const cases = [
    ['空白变体', ['Content-Disposition: form-data; name = "model"']],
    ['伪装文件', ['Content-Disposition: form-data; name="model"; filename="x"']],
    [
      '重复 Content-Disposition',
      ['Content-Disposition: form-data; name="model"', 'Content-Disposition: form-data; name="model"'],
    ],
    ['未知参数', ['Content-Disposition: form-data; name="model"; foo="bar"']],
    ['未加引号', ['Content-Disposition: form-data; name=model']],
  ];
  for (const [label, headers] of cases) {
    const calls = stubFetch(() => {
      throw new Error(`${label} 不应触达上游`);
    });
    const rawBody = buildMultipartRawParts({
      boundary,
      parts: [
        { headers, body: 'fun-asr' },
        {
          headers: ['Content-Disposition: form-data; name="file"; filename="voice.wav"'],
          body: wav,
        },
      ],
    });
    await assert.rejects(
      handleAudioTranscriptionRequest({
        res: fakeRes(),
        aggregate: agg,
        rawBody,
        contentType: `multipart/form-data; boundary=${boundary}`,
        clientHeaders: {},
      }),
      (err) => err instanceof HttpError && err.status === 400,
      label
    );
    assert.equal(calls.length, 0, label);
  }
});

test('ASR：文本与 file-like 混合的重复 model 字段 400，不触达上游', async () => {
  const agg = aggregate([asrResource()]);
  const boundary = '----subdeck-mixed-duplicate';
  const secondPartVariants = [
    [
      'Content-Disposition: form-data; name="model"',
      'X-Note: filename="x"',
    ],
    ['Content-Disposition: form-data; name="model"; filename="x"'],
  ];
  for (const secondHeaders of secondPartVariants) {
    const rawBody = buildMultipartRawParts({
      boundary,
      parts: [
        { headers: ['Content-Disposition: form-data; name="model"'], body: 'fun-asr' },
        { headers: secondHeaders, body: 'other-model' },
        {
          headers: ['Content-Disposition: form-data; name="file"; filename="voice.wav"'],
          body: buildSilentWav(1, 8000),
        },
      ],
    });
    assert.equal(multipartFieldValues(rawBody, boundary, 'model').length, 2);
    const calls = stubFetch(() => {
      throw new Error('混合重复 model 不应触达上游');
    });
    await assert.rejects(
      handleAudioTranscriptionRequest({
        res: fakeRes(),
        aggregate: agg,
        rawBody,
        contentType: `multipart/form-data; boundary=${boundary}`,
        clientHeaders: {},
      }),
      (err) =>
        err instanceof HttpError && err.status === 400 && /model 字段重复/.test(err.message)
    );
    assert.equal(calls.length, 0);
  }
});

test('ASR：没有 model 字段时注入选中资源的上游模型，文件字节不变', async () => {
  const agg = aggregate([asrResource()]);
  const boundary = '----subdeck-inject-model';
  const wav = buildSilentWav(1, 8000);
  const rawBody = buildMultipartRawParts({
    boundary,
    parts: [
      {
        headers: ['Content-Disposition: form-data; name="language"'],
        body: 'zh',
      },
      {
        headers: ['Content-Disposition: form-data; name="file"; filename="voice.wav"'],
        body: wav,
      },
    ],
  });
  assert.equal(multipartFieldValues(rawBody, boundary, 'model').length, 0);
  let upstreamRaw = null;
  const calls = stubFetch(({ init }) => {
    upstreamRaw = Buffer.from(init.body);
    return new Response(JSON.stringify({ text: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  await handleAudioTranscriptionRequest({
    res: fakeRes(),
    aggregate: agg,
    rawBody,
    contentType: `multipart/form-data; boundary=${boundary}`,
    clientHeaders: {},
  });
  assert.equal(calls.length, 1);
  assert.equal(multipartFieldValues(upstreamRaw, boundary, 'model').length, 1);
  assert.equal(extractMultipartFields(upstreamRaw, boundary, ['model']).model, 'fun-asr');
  assert.equal(extractMultipartFields(upstreamRaw, boundary, ['language']).language, 'zh');
  assert.deepEqual(extractMultipartFileBuffer(upstreamRaw, boundary), wav);
  assert.equal(multipartBoundary(`multipart/form-data; boundary=${boundary}`), boundary);
});

test('ASR：Content-Disposition 大小写与参数顺序不影响严格解析', async () => {
  const agg = aggregate([asrResource()]);
  const boundary = '----subdeck-disposition-order';
  const wav = buildSilentWav(1, 8000);
  const rawBody = buildMultipartRawParts({
    boundary,
    parts: [
      {
        headers: ['Content-Disposition: FORM-DATA; NAME="model"'],
        body: 'client-claimed-model',
      },
      {
        headers: [
          'content-disposition: form-data; filename="voice.wav"; name="file"',
          'Content-Type: audio/wav',
        ],
        body: wav,
      },
    ],
  });
  let upstreamRaw = null;
  const calls = stubFetch(({ init }) => {
    upstreamRaw = Buffer.from(init.body);
    return new Response(JSON.stringify({ text: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  await handleAudioTranscriptionRequest({
    res: fakeRes(),
    aggregate: agg,
    rawBody,
    contentType: `multipart/form-data; boundary=${boundary}`,
    clientHeaders: {},
  });
  assert.equal(calls.length, 1);
  assert.equal(extractMultipartFields(upstreamRaw, boundary, ['model']).model, 'fun-asr');
  assert.deepEqual(extractMultipartFileBuffer(upstreamRaw, boundary), wav);
});

test('ASR：Content-Type 严格解析 boundary，拒绝歧义参数并重建 canonical 头', () => {
  const cases = [
    ['multipart/form-data; boundary=abc', 200, 'abc', 'multipart/form-data; boundary=abc'],
    ['Multipart/Form-Data; Boundary="a=b"', 200, 'a=b', 'multipart/form-data; boundary="a=b"'],
    ['multipart/form-data; boundary="a b"', 200, 'a b', 'multipart/form-data; boundary="a b"'],
    [
      'multipart/form-data; charset=utf-8; boundary=abc',
      200,
      'abc',
      'multipart/form-data; boundary=abc',
    ],
    ['multipart/form-data; xboundary=EVIL; boundary=REAL', 400],
    ['multipart/form-data; note="boundary=EVIL"; boundary=REAL', 400],
    ['multipart/form-data; boundary=REAL; boundary=EVIL', 400],
    ['multipart/form-data; boundary="REAL"; boundary=EVIL', 400],
    ['multipart/form-data; boundary = REAL', 400],
    ['multipart/form-data;  boundary=REAL', 400],
    ['multipart/form-data;\tboundary=REAL', 400],
    ['multipart/form-data; boundary=REAL;', 400],
    ['multipart/form-data; boundary=REAL extra', 400],
    ['multipart/form-data; boundary="REAL', 400],
    ['multipart/form-data; boundary=""', 400],
    ['multipart/form-data; boundary=RE"AL', 400],
    [`multipart/form-data; boundary=${'a'.repeat(71)}`, 400],
    ['multipart/form-datax; boundary=REAL', 415],
    ['multipart/form-data', 415],
    ['application/json', 415],
    ['', 415],
  ];
  for (const [value, status, boundary, canonical] of cases) {
    const parsed = parseMultipartContentType(value);
    assert.equal(parsed.status, status, value);
    assert.equal(parsed.ok, status === 200, value);
    if (status === 200) {
      assert.equal(parsed.boundary, boundary, value);
      assert.equal(parsed.contentType, canonical, value);
      assert.equal(multipartBoundary(value), boundary, value);
    } else {
      assert.equal(parsed.boundary, '', value);
      assert.equal(multipartBoundary(value), '', value);
    }
  }
});

async function assertAsrAmbiguousContentTypes() {
  const agg = aggregate([asrResource()]);
  const boundary = '----subdeck-content-type';
  const wav = buildSilentWav(1, 8000);
  const rawBody = buildMultipartRawParts({
    boundary,
    parts: [
      { headers: ['Content-Disposition: form-data; name="model"'], body: 'client-model' },
      {
        headers: ['Content-Disposition: form-data; name="file"; filename="voice.wav"'],
        body: wav,
      },
    ],
  });
  const badTypes = [
    [`multipart/form-data; xboundary=EVIL; boundary=${boundary}`, 400],
    [`multipart/form-data; note="boundary=EVIL"; boundary=${boundary}`, 400],
    [`multipart/form-data; boundary=${boundary}; boundary=EVIL`, 400],
    [`multipart/form-data; boundary="${boundary}"; boundary=EVIL`, 400],
    [`multipart/form-data; boundary = ${boundary}`, 400],
    [`multipart/form-data;  boundary=${boundary}`, 400],
    [`multipart/form-datax; boundary=${boundary}`, 415],
  ];
  for (const [contentType, status] of badTypes) {
    const calls = stubFetch(() => {
      throw new Error(`Content-Type 歧义不应触达上游：${contentType}`);
    });
    await assert.rejects(
      handleAudioTranscriptionRequest({
        res: fakeRes(),
        aggregate: agg,
        rawBody,
        contentType,
        clientHeaders: {},
      }),
      (err) => err instanceof HttpError && err.status === status,
      contentType
    );
    assert.equal(calls.length, 0, contentType);
  }
  return { agg, boundary, wav, rawBody };
}

async function assertAsrCanonicalContentType(agg, boundary, wav, rawBody) {
  let upstreamContentType = '';
  let upstreamRaw = null;
  const calls = stubFetch(({ init }) => {
    upstreamContentType = init.headers['content-type'];
    upstreamRaw = Buffer.from(init.body);
    return new Response(JSON.stringify({ text: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  await handleAudioTranscriptionRequest({
    res: fakeRes(),
    aggregate: agg,
    rawBody,
    contentType: `Multipart/Form-Data; Boundary="${boundary}"; charset=utf-8`,
    clientHeaders: {},
  });
  assert.equal(calls.length, 1);
  assert.equal(upstreamContentType, `multipart/form-data; boundary=${boundary}`);
  assert.equal(extractMultipartFields(upstreamRaw, boundary, ['model']).model, 'fun-asr');
  assert.ok(!upstreamRaw.includes(Buffer.from('client-model')));
  assert.deepEqual(extractMultipartFileBuffer(upstreamRaw, boundary), wav);
}

test('ASR：Content-Type 歧义 400/415 且不触达上游，合法变体转发 canonical 头', async () => {
  const { agg, boundary, wav, rawBody } = await assertAsrAmbiguousContentTypes();
  await assertAsrCanonicalContentType(agg, boundary, wav, rawBody);
});

test('ASR：body 与 boundary 不匹配、缺结束标记、preamble/epilogue 一律 400', async () => {
  const agg = aggregate([asrResource()]);
  const boundary = '----subdeck-body-boundary';
  const other = '----subdeck-evil-boundary';
  const wav = buildSilentWav(1, 8000);
  const parts = [
    { headers: ['Content-Disposition: form-data; name="model"'], body: 'client-model' },
    {
      headers: ['Content-Disposition: form-data; name="file"; filename="voice.wav"'],
      body: wav,
    },
  ];
  const bodyFor = (value) => buildMultipartRawParts({ boundary: value, parts });
  const withoutClose = Buffer.from(bodyFor(boundary).toString('latin1').replace(/\r\n--[^\r\n]+--\r\n$/, ''));
  const cases = [
    ['body 使用另一 boundary', `multipart/form-data; boundary=${boundary}`, bodyFor(other)],
    ['缺结束 boundary', `multipart/form-data; boundary=${boundary}`, withoutClose],
    ['preamble', `multipart/form-data; boundary=${boundary}`, Buffer.concat([Buffer.from('preamble\r\n'), bodyFor(boundary)])],
    ['epilogue', `multipart/form-data; boundary=${boundary}`, Buffer.concat([bodyFor(boundary), Buffer.from('junk')])],
    ['LF-only', `multipart/form-data; boundary=${boundary}`, Buffer.from(bodyFor(boundary).toString('latin1').replace(/\r\n/g, '\n'), 'latin1')],
  ];
  for (const [label, contentType, rawBody] of cases) {
    const calls = stubFetch(() => {
      throw new Error(`${label} 不应触达上游`);
    });
    await assert.rejects(
      handleAudioTranscriptionRequest({
        res: fakeRes(),
        aggregate: agg,
        rawBody,
        contentType,
        clientHeaders: {},
      }),
      (err) => err instanceof HttpError && err.status === 400,
      label
    );
    assert.equal(calls.length, 0, label);
  }
});

test('ASR：model 字段名大小写/空白/编码变体与 filename* 一律 400', async () => {
  const agg = aggregate([asrResource()]);
  const boundary = '----subdeck-model-name-variants';
  const wav = buildSilentWav(1, 8000);
  const headers = [
    ['Content-Disposition: form-data; name="Model"'],
    ['Content-Disposition: form-data; name="model "'],
    ['Content-Disposition: form-data; name=" model"'],
    ['Content-Disposition: form-data; name="%6dodel"'],
    ['Content-Disposition: form-data; name="model"; filename*=UTF-8\'\'x'],
    ['Content-Disposition: form-data;  name="model"'],
  ];
  for (const partHeaders of headers) {
    const calls = stubFetch(() => {
      throw new Error(`model 字段名变体不应触达上游：${partHeaders.join('|')}`);
    });
    const rawBody = buildMultipartRawParts({
      boundary,
      parts: [
        { headers: partHeaders, body: 'evil-model' },
        {
          headers: ['Content-Disposition: form-data; name="file"; filename="voice.wav"'],
          body: wav,
        },
      ],
    });
    await assert.rejects(
      handleAudioTranscriptionRequest({
        res: fakeRes(),
        aggregate: agg,
        rawBody,
        contentType: `multipart/form-data; boundary=${boundary}`,
        clientHeaders: {},
      }),
      (err) => err instanceof HttpError && err.status === 400,
      partHeaders.join('|')
    );
    assert.equal(calls.length, 0, partHeaders.join('|'));
  }
});

function createForgedWavFixture() {
  const resource = addResource({
    modelType: 'asr',
    model: 'fun-asr',
    endpoints: [
      { type: 'audio-transcription', path: '/v1/audio/transcriptions', method: 'POST' },
    ],
  });
  const agg = aggregate([resource]);
  const boundary = '----subdeck-forged-wav';

  const forgedByteRate = buildSilentWav(2, 8000);
  forgedByteRate.writeUInt32LE(1, 28); // byteRate=1，与 sampleRate/blockAlign 不一致
  assert.equal(estimateWavSeconds(forgedByteRate), 0);

  const forgedChannels = buildSilentWav(2, 8000);
  forgedChannels.writeUInt16LE(0, 22); // channels=0
  assert.equal(estimateWavSeconds(forgedChannels), 0);

  const largeDataSize = buildSilentWav(2, 8000);
  largeDataSize.writeUInt32LE(25 * 1024 * 1024, 40); // data 声明远大于实际字节
  assert.equal(estimateWavSeconds(largeDataSize), 2, 'data 时长不能超过实际字节');

  const underclaimedDataSize = buildSilentWav(2, 8000);
  underclaimedDataSize.writeUInt32LE(1, 40); // data 只声明 1 字节，实际仍带 2 秒音频
  assert.equal(estimateWavSeconds(underclaimedDataSize), 0, 'dataSize 小于实际字节时按未知处理');
  return { agg, boundary, forgedByteRate, underclaimedDataSize };
}

async function assertUnderclaimedWavUsage(agg, boundary, underclaimedDataSize) {
  // 小 dataSize 不能让本地时长变精确；上游返回 2 秒时仍按 2 秒计费。
  stubFetch(() =>
    new Response(JSON.stringify({ text: 'ok', usage: { seconds: 2 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  );
  const underclaimUsage = [];
  await handleAudioTranscriptionRequest({
    res: fakeRes(),
    aggregate: agg,
    rawBody: buildMultipartWithModelFields({
      models: ['fun-asr'],
      wav: underclaimedDataSize,
      boundary,
    }),
    contentType: `multipart/form-data; boundary=${boundary}`,
    clientHeaders: {},
    onUsage: (value) => underclaimUsage.push(value),
  });
  assert.equal(underclaimUsage[0].detail.units.audio_seconds, 2);
  assert.equal(underclaimUsage[0].detail.usage_estimated, undefined);
}

async function assertForgedWavUsage(agg, boundary, forgedByteRate) {
  // 头部伪造 + 上游返回 1e300：不得计任何 audio_seconds，只记 requests 并标未知。
  stubFetch(() =>
    new Response(JSON.stringify({ text: 'ok', usage: { seconds: 1e300 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  );
  const forgedUsage = [];
  await handleAudioTranscriptionRequest({
    res: fakeRes(),
    aggregate: agg,
    rawBody: buildMultipartWithModelFields({
      models: ['fun-asr'],
      wav: forgedByteRate,
      boundary,
    }),
    contentType: `multipart/form-data; boundary=${boundary}`,
    clientHeaders: {},
    onUsage: (value) => forgedUsage.push(value),
  });
  assert.equal(forgedUsage[0].detail.units.audio_seconds, undefined);
  assert.equal(forgedUsage[0].detail.units.requests, 1);
  assert.equal(forgedUsage[0].detail.usage_estimated, true);
  assert.equal(forgedUsage[0].detail.cost_unknown, true);

  // 合法 WAV 2 秒 + 上游 1e300：回退本地精确值 2 秒。
  stubFetch(() =>
    new Response(JSON.stringify({ text: 'ok', usage: { seconds: 1e300 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  );
  const fallbackUsage = [];
  await handleAudioTranscriptionRequest({
    res: fakeRes(),
    aggregate: agg,
    rawBody: buildMultipartWithModelFields({
      models: ['fun-asr'],
      wav: buildSilentWav(2, 8000),
      boundary,
    }),
    contentType: `multipart/form-data; boundary=${boundary}`,
    clientHeaders: {},
    onUsage: (value) => fallbackUsage.push(value),
  });
  assert.equal(fallbackUsage[0].detail.units.audio_seconds, 2);
  assert.equal(fallbackUsage[0].detail.usage_estimated, undefined);
  assert.equal(fallbackUsage[0].detail.cost_unknown, undefined);
}

async function assertTrustedWavSeconds(agg, boundary) {
  // 上游 1.5 秒在本地 2 秒的容差内，优先采用上游值。
  stubFetch(() =>
    new Response(JSON.stringify({ text: 'ok', usage: { seconds: 1.5 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  );
  const trustedUsage = [];
  await handleAudioTranscriptionRequest({
    res: fakeRes(),
    aggregate: agg,
    rawBody: buildMultipartWithModelFields({
      models: ['fun-asr'],
      wav: buildSilentWav(2, 8000),
      boundary,
    }),
    contentType: `multipart/form-data; boundary=${boundary}`,
    clientHeaders: {},
    onUsage: (value) => trustedUsage.push(value),
  });
  assert.equal(trustedUsage[0].detail.units.audio_seconds, 1.5);
}

test('ASR：伪造 WAV 头不自洽时不计时长；上游超范围秒数回退本地或标记未知', async () => {
  const { agg, boundary, forgedByteRate, underclaimedDataSize } = createForgedWavFixture();
  await assertUnderclaimedWavUsage(agg, boundary, underclaimedDataSize);
  await assertForgedWavUsage(agg, boundary, forgedByteRate);
  await assertTrustedWavSeconds(agg, boundary);
});

test('ASR 准入：并发与在途字节上限，release 可幂等释放', () => {
  resetAiGatewayState();
  assert.equal(MAX_ASR_CONCURRENT, 2);
  assert.ok(MAX_ASR_INFLIGHT_BYTES >= MAX_ASR_BODY_BYTES * MAX_ASR_CONCURRENT);
  const first = acquireAsrCapacity(MAX_ASR_BODY_BYTES);
  const second = acquireAsrCapacity(MAX_ASR_BODY_BYTES);
  assert.ok(first);
  assert.ok(second);
  assert.equal(acquireAsrCapacity(MAX_ASR_BODY_BYTES), null);
  assert.deepEqual(asrCapacityState(), {
    requests: 2,
    bytes: MAX_ASR_BODY_BYTES * 2,
  });

  first();
  first();
  const third = acquireAsrCapacity(MAX_ASR_BODY_BYTES);
  assert.ok(third, '释放后必须能重新准入');
  second();
  third();
  assert.deepEqual(asrCapacityState(), { requests: 0, bytes: 0 });

  // chunked（无 Content-Length）按最大请求体预留，仍有上界。
  const chunked = acquireAsrCapacity(0);
  assert.ok(chunked);
  assert.deepEqual(asrCapacityState(), { requests: 1, bytes: MAX_ASR_BODY_BYTES });
  chunked();
  assert.deepEqual(asrCapacityState(), { requests: 0, bytes: 0 });
});

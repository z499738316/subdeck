import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-ai-speech-'));
process.env.DATA_DIR = dataDir;

const {
  AiUpstreamError,
  buildSilentWav,
  estimateMp3Seconds,
  estimateWavSeconds,
  extractMultipartFields,
  handleAudioSpeechRequest,
  handleAudioTranscriptionRequest,
  multipartBoundary,
  resetAiGatewayState,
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
function addResource({ modelType, model, endpoints, typeConfig = {} }) {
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
    enabled: true,
    aiKeyCipher: encryptSecret('speech-upstream-key'),
    ai: {
      protocol: 'openai',
      modelType,
      endpoints,
      baseUrl: 'https://1.1.1.1',
      model,
      auth: 'auto',
      allowPrivate: false,
      capabilities: ['text'],
      typeConfig,
      limits: {},
    },
  });
}

function aggregate(resources, config = {}) {
  return {
    id: 800 + counter,
    name: '语音聚合',
    slug: 'speech-gw',
    kind: 'ai',
    enabled: true,
    config: {
      modelIds: resources.map((item) => item.id),
      strategy: 'first',
      failover: true,
      ...config,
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

function ttsResource(typeConfig = {}) {
  return addResource({
    modelType: 'tts',
    model: 'qwen3-tts-flash',
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
    typeConfig,
  });
}

test('TTS：二进制字节、content-type 与 content-length 原样返回', async () => {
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
  assert.deepEqual(Buffer.concat(res.chunks), audio);
  assert.equal(usage[0].detail.units.characters, 6);
  assert.equal(usage[0].record, true);
});

test('TTS：上游 4xx JSON 按 JSON 错误处理，不写音频响应', async () => {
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
      body: { model: 'qwen3-tts-flash', input: 'hi' },
      clientHeaders: {},
    }),
    (err) => {
      assert.ok(err instanceof AiUpstreamError);
      assert.equal(err.status, 400);
      assert.ok(!err.detail.includes('speech-upstream-key'));
      return true;
    }
  );
  assert.equal(res.status, 0);
  assert.equal(res.chunks.length, 0);
});

test('TTS strictVoices：默认放行列表外音色，开启后 400 且上游 0 次', async () => {
  const permissive = ttsResource();
  const calls = stubFetch(() =>
    new Response(Buffer.from('mp3'), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    })
  );
  await handleAudioSpeechRequest({
    res: fakeRes(),
    aggregate: aggregate([permissive]),
    body: { model: 'qwen3-tts-flash', input: 'hi', voice: 'custom-voice' },
    clientHeaders: {},
  });
  assert.equal(calls.length, 1);
  assert.equal(JSON.parse(calls[0].init.body).voice, 'custom-voice');

  const strict = ttsResource({ voices: ['serena'], strictVoices: true });
  const strictCalls = stubFetch(() => {
    throw new Error('不应触达上游');
  });
  await assert.rejects(
    handleAudioSpeechRequest({
      res: fakeRes(),
      aggregate: aggregate([strict]),
      body: { model: 'qwen3-tts-flash', input: 'hi', voice: 'custom-voice' },
      clientHeaders: {},
    }),
    (err) => err instanceof HttpError && err.status === 400 && /不在该模型的预设音色/.test(err.message)
  );
  assert.equal(strictCalls.length, 0);

  const validCalls = stubFetch(() =>
    new Response(Buffer.from('mp3'), {
      status: 200,
      headers: { 'content-type': 'audio/mpeg' },
    })
  );
  await handleAudioSpeechRequest({
    res: fakeRes(),
    aggregate: aggregate([strict]),
    body: { model: 'qwen3-tts-flash', input: 'hi', voice: 'serena' },
    clientHeaders: {},
  });
  assert.equal(validCalls.length, 1);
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

test('ASR：multipart boundary、原始字节与字段原样到达上游，响应 JSON 透传', async () => {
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

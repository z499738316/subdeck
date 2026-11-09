import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tts-providers-'));
process.env.DATA_DIR = dataDir;

const {
  AiUpstreamError,
  TTS_DEFAULT_AZURE_API_VERSION,
  TTS_DEFAULT_CLUSTER,
  TTS_DEFAULT_FORMAT,
  TTS_DEFAULT_RESOURCE_ID,
  TTS_DEFAULT_SAMPLE_RATE,
  TTS_DEFAULT_VOICE,
  TTS_MAX_AUDIO_BYTES,
  TTS_MAX_INPUT_CODEPOINTS,
  TTS_MAX_LINE_BYTES,
  TTS_MAX_RESPONSE_BYTES,
  TTS_PROVIDERS,
  collectVolcTtsAudio,
  handleAudioSpeechRequest,
  resetAiGatewayState,
  resolveTtsProvider,
  resolveTtsRequest,
  testAiUpstream,
} = await import('../src/ai-gateway.js');
const { db, insertResource } = await import('../src/db.js');
const { encryptSecret } = await import('../src/crypto.js');
const { HttpError } = await import('../src/errors.js');

const UPSTREAM_KEY = 'test-tts-key-do-not-use';
const VOLC_KEY = 'appid-test|token-test';
const AUDIO = Buffer.from([0x49, 0x44, 0x33, 4, 5, 6, 7, 8]);

const PROVIDER_PATHS = {
  openai: '/v1/audio/speech',
  azure: '/openai/deployments/azure-deploy/audio/speech',
  'volcengine-v1': '/api/v1/tts',
  'volcengine-v3': '/api/v3/tts/unidirectional',
  minimax: '/v1/t2a_v2',
};
const PROVIDER_MODELS = {
  openai: 'tts-model',
  azure: 'azure-deploy',
  'volcengine-v1': 'volc-v1-model',
  'volcengine-v3': 'volc-v3-model',
  minimax: 'speech-01-turbo',
};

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
function addResource({ modelType = 'tts', model, endpoints, typeConfig = {}, key = UPSTREAM_KEY, auth = 'auto' }) {
  counter += 1;
  return insertResource({
    slug: `tts-${counter}`,
    name: `语音 ${counter}`,
    kind: 'ai_model',
    behavior: 'classical',
    format: 'text',
    interval: 86400,
    description: '',
    content: '',
    accessToken: '',
    enabled: true,
    aiKeyCipher: key ? encryptSecret(key) : '',
    ai: {
      protocol: 'openai',
      modelType,
      endpoints,
      baseUrl: 'https://1.1.1.1',
      model: model || PROVIDER_MODELS[typeConfig.provider] || 'tts-model',
      auth,
      allowPrivate: false,
      capabilities: ['text'],
      typeConfig,
      limits: {},
    },
  });
}

function providerResource(provider, typeConfig = {}, options = {}) {
  const model = options.model || PROVIDER_MODELS[provider];
  return addResource({
    model,
    endpoints: [
      {
        type: 'audio-speech',
        path: options.path || PROVIDER_PATHS[provider],
        method: 'POST',
      },
    ],
    typeConfig: provider === 'openai' && options.legacyOpenAi
      ? typeConfig
      : { provider, ...typeConfig },
    key: options.key === undefined
      ? (provider === 'volcengine-v1' || provider === 'volcengine-v3' ? VOLC_KEY : UPSTREAM_KEY)
      : options.key,
    auth: options.auth || 'auto',
  });
}

function aggregate(resources, config = {}) {
  return {
    id: 800 + counter,
    name: '语音聚合',
    slug: 'tts-gw',
    kind: 'ai',
    enabled: true,
    config: {
      modelIds: resources.map((item) => item.id),
      strategy: 'first',
      failover: true,
      scene: 'speech',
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
    return handler({ url: String(url), init, index: calls.length - 1 });
  };
  return calls;
}

/** 把任意字节序列切块，模拟真实网络分包与 UTF-8 边界。 */
function byteStream(buffer, cuts = []) {
  const offsets = [...new Set(cuts)].filter((value) => value > 0 && value < buffer.length).sort(
    (a, b) => a - b
  );
  const chunks = [];
  let start = 0;
  for (const end of offsets) {
    chunks.push(buffer.subarray(start, end));
    start = end;
  }
  if (start < buffer.length) chunks.push(buffer.subarray(start));
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
      controller.close();
    },
  });
}

function ndjson(lines, { cuts = [] } = {}) {
  const text = Array.isArray(lines) ? lines.join('\n') : String(lines);
  const buffer = Buffer.from(text, 'utf8');
  return new Response(byteStream(buffer, cuts), {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}

function ndjsonLine(buffer) {
  return JSON.stringify({ code: 0, data: buffer.toString('base64') });
}

const V3_END = JSON.stringify({ code: 20000000, data: null });

async function speechRequest({ agg, body = {}, onUsage, res = fakeRes(), signal }) {
  await handleAudioSpeechRequest({
    res,
    aggregate: agg,
    body,
    clientHeaders: {},
    signal,
    onUsage,
  });
  return res;
}

function jsonBody(init) {
  return JSON.parse(Buffer.isBuffer(init.body) ? init.body.toString('utf8') : String(init.body));
}

function textResponse(body, status = 200, headers = {}) {
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function binaryResponse(buffer = AUDIO, headers = {}) {
  return new Response(buffer, {
    status: 200,
    headers: {
      'content-type': 'audio/mpeg',
      'content-length': String(buffer.length),
      ...headers,
    },
  });
}

function assertAudioResponse(res, expected) {
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'audio/mpeg');
  assert.equal(res.headers['content-length'], String(expected.length));
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(Buffer.concat(res.chunks), expected);
}

function usageOf(values) {
  assert.equal(values.length, 1);
  return values[0];
}

test('openai provider：旧资源无 provider 时请求体原样透传、二进制响应与码点计费', async () => {
  const resource = addResource({
    legacyOpenAi: true,
    endpoints: [{ type: 'audio-speech', path: '/v1/audio/speech', method: 'POST' }],
  });
  const agg = aggregate([resource]);
  const calls = stubFetch(() => binaryResponse());

  const usage = [];
  const res = await speechRequest({
    agg,
    body: {
      model: 'client-model',
      input: '你好😀',
      voice: 'serena',
      response_format: 'mp3',
      instructions: '按原样转发',
      unknown_field: { keep: true },
    },
    onUsage: (value) => usage.push(value),
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://1.1.1.1/v1/audio/speech');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${UPSTREAM_KEY}`);
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.deepEqual(jsonBody(calls[0].init), {
    model: 'tts-model',
    input: '你好😀',
    voice: 'serena',
    response_format: 'mp3',
    instructions: '按原样转发',
    unknown_field: { keep: true },
  });
  assertAudioResponse(res, AUDIO);
  const entry = usageOf(usage);
  assert.equal(entry.detail.units.characters, 3);
  assert.equal(entry.detail.units.requests, 1);
  assert.equal(entry.detail.request_type, 'audio_speech');
});

test('openai provider：defaultVoice 仅在缺 voice 时注入；auth=none 不发 Authorization', async () => {
  const withVoice = providerResource('openai', { defaultVoice: 'serena' });
  let calls = stubFetch(() => binaryResponse());
  await speechRequest({
    agg: aggregate([withVoice]),
    body: { input: 'hi', response_format: 'mp3' },
  });
  assert.equal(jsonBody(calls[0].init).voice, 'serena');
  assert.equal(jsonBody(calls[0].init).model, 'tts-model');

  const none = providerResource('openai', {}, { auth: 'none', key: '' });
  calls = stubFetch(() => binaryResponse());
  await speechRequest({ agg: aggregate([none]), body: { input: 'hi', voice: 'alloy' } });
  assert.equal(calls[0].init.headers.authorization, undefined);
});

test('azure provider：deployment URL、api-key、去 model 与默认 apiVersion', async () => {
  const resource = providerResource('azure');
  const calls = stubFetch(() =>
    binaryResponse(AUDIO, { 'content-type': 'audio/wav' })
  );
  const res = await speechRequest({
    agg: aggregate([resource]),
    body: { model: 'client-model', input: 'hi', voice: 'alloy', extra: 1 },
  });

  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].url,
    'https://1.1.1.1/openai/deployments/azure-deploy/audio/speech?api-version=2024-02-15-preview'
  );
  assert.equal(calls[0].init.headers['api-key'], UPSTREAM_KEY);
  assert.equal(calls[0].init.headers.authorization, undefined);
  assert.deepEqual(jsonBody(calls[0].init), {
    input: 'hi',
    voice: 'alloy',
    extra: 1,
    response_format: 'mp3',
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'audio/wav');
  assert.deepEqual(Buffer.concat(res.chunks), AUDIO);

  const custom = providerResource('azure', { apiVersion: '2025-01-01-preview' }, {
    model: 'dep/loy',
  });
  const customCalls = stubFetch(() => binaryResponse());
  await speechRequest({
    agg: aggregate([custom]),
    body: { model: 'client-model', input: 'hi', voice: 'alloy' },
  });
  assert.equal(
    customCalls[0].url,
    'https://1.1.1.1/openai/deployments/dep%2Floy/audio/speech?api-version=2025-01-01-preview'
  );
});

test('volcengine-v1：两段 Key、Bearer; 鉴权、请求映射与 JSON base64 响应', async () => {
  const resource = providerResource('volcengine-v1', {
    defaultVoice: 'zh_male_custom_bigtts',
    format: 'mp3',
    sampleRate: 16000,
    cluster: 'custom_cluster',
  });
  const calls = stubFetch(() =>
    textResponse({ code: 3000, data: AUDIO.toString('base64') })
  );
  const usage = [];
  const res = await speechRequest({
    agg: aggregate([resource]),
    body: {
      input: '你好😀',
      voice: 'alloy',
      response_format: 'aac',
      model: 'client-model',
      unknown: 'ignored',
    },
    onUsage: (value) => usage.push(value),
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://1.1.1.1/api/v1/tts');
  assert.equal(calls[0].init.headers.authorization, 'Bearer;token-test');
  assert.equal(calls[0].init.headers['x-api-key'], undefined);
  assert.equal(calls[0].init.headers.authorization.includes(' '), false);
  const body = jsonBody(calls[0].init);
  assert.deepEqual(body.app, {
    appid: 'appid-test',
    token: 'token-test',
    cluster: 'custom_cluster',
  });
  assert.deepEqual(body.user, { uid: 'subdeck' });
  assert.deepEqual(body.audio, {
    voice_type: 'zh_male_M392_conversation_wvae_bigtts',
    encoding: 'mp3',
    rate: 16000,
  });
  assert.equal(body.request.text, '你好😀');
  assert.equal(body.request.operation, 'query');
  assert.match(
    body.request.reqid,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  );
  assert.equal(body.model, undefined);
  assert.equal(body.voice, undefined);
  assert.equal(body.response_format, undefined);
  assert.equal(body.unknown, undefined);
  assertAudioResponse(res, AUDIO);
  assert.equal(usageOf(usage).detail.units.characters, 3);
});

test('volcengine-v1：缺省 voice/defaultVoice、未知格式回落 mp3 与连续请求 reqid 唯一', async () => {
  const resource = providerResource('volcengine-v1', {
    defaultVoice: 'zh_male_custom_bigtts',
  });
  const agg = aggregate([resource]);
  const calls = stubFetch(() => textResponse({ code: 3000, data: AUDIO.toString('base64') }));

  await speechRequest({ agg, body: { input: 'hi' } });
  assert.equal(jsonBody(calls[0].init).audio.voice_type, 'zh_male_custom_bigtts');
  assert.equal(jsonBody(calls[0].init).audio.encoding, 'mp3');

  await speechRequest({ agg, body: { input: 'hi', response_format: 'weird-format' } });
  assert.equal(jsonBody(calls[1].init).audio.encoding, 'mp3');

  await speechRequest({ agg, body: { input: 'hi', response_format: 'opus' } });
  assert.equal(jsonBody(calls[2].init).audio.encoding, 'ogg_opus');

  const ids = calls.map((call) => jsonBody(call.init).request.reqid);
  assert.equal(new Set(ids).size, ids.length, '每次请求必须生成新的 reqid');
});

test('volcengine-v1：非法 Key、未配置 voice 与业务错误映射', async () => {
  const agg = aggregate([providerResource('volcengine-v1')]);

  for (const key of ['single-segment', 'a|b|c', '|token', 'appid|']) {
    const resource = providerResource('volcengine-v1', {}, { key });
    const calls = stubFetch(() => {
      throw new Error('非法 Key 不应触达上游');
    });
    await assert.rejects(
      speechRequest({
        agg: aggregate([resource]),
        body: { input: 'hi', voice: 'alloy' },
      }),
      (err) => err instanceof AiUpstreamError && err.status === 502,
      key
    );
    assert.equal(calls.length, 0, key);
  }

  const noVoice = providerResource('volcengine-v1');
  const noVoiceCalls = stubFetch(() => {
    throw new Error('缺 voice 不应触达上游');
  });
  await assert.rejects(
    speechRequest({ agg: aggregate([noVoice]), body: { input: 'hi' } }),
    (err) => err instanceof HttpError && err.status === 400 && /voice/.test(err.message)
  );
  assert.equal(noVoiceCalls.length, 0);

  const cases = [
    [{ code: 3001, message: 'text too long' }, 400],
    [{ code: 45000000, message: 'quota exceeded' }, 429],
    [{ code: 45000000, message: 'speaker permission denied' }, 502],
    [{ code: 50000000, message: 'internal error' }, 502],
  ];
  for (const [payload, status] of cases) {
    stubFetch(() => textResponse(payload));
    const usage = [];
    const res = fakeRes();
    await assert.rejects(
      speechRequest({
        agg,
        body: { input: 'hi', voice: 'alloy' },
        onUsage: (value) => usage.push(value),
        res,
      }),
      (err) => err instanceof AiUpstreamError && err.status === status,
      String(payload.code)
    );
    assert.equal(res.status, 0);
    assert.equal(usage.length, 0);
  }
});

test('volcengine-v3 new-console：X-Api-Key、请求体纯净与 NDJSON 字节拼接', async () => {
  const resource = providerResource('volcengine-v3', {
    authMode: 'new-console',
    resourceId: 'seed-tts-2.0',
    protocol: 'http-chunked',
    defaultVoice: 'zh_male_custom_bigtts',
    format: 'mp3',
    sampleRate: 24000,
  });
  const first = Buffer.from([0x49, 0x44, 0x33, 1, 2]);
  const second = Buffer.from([0xff, 0xfb, 0x90, 3, 4, 5]);
  const payload = Buffer.from(
    [
      JSON.stringify({ code: 20000000, data: first.toString('base64') }),
      '',
      ndjsonLine(second),
      V3_END,
    ].join('\r\n')
  );
  const calls = stubFetch(() =>
    new Response(byteStream(payload, [1, 7, 31, payload.length - 3]), {
      status: 200,
      headers: { 'content-type': 'application/x-ndjson' },
    })
  );

  const usage = [];
  const res = await speechRequest({
    agg: aggregate([resource]),
    body: {
      input: '你好😀',
      voice: 'zh_male_other_bigtts',
      response_format: 'mp3',
      instructions: '忽略我',
      stream: true,
    },
    onUsage: (value) => usage.push(value),
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://1.1.1.1/api/v3/tts/unidirectional');
  const headers = calls[0].init.headers;
  assert.equal(headers['x-api-key'], 'token-test');
  assert.equal(headers['x-api-resource-id'], 'seed-tts-2.0');
  assert.match(
    headers['x-api-request-id'],
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  );
  assert.equal(headers.authorization, undefined);
  assert.equal(headers['x-api-app-id'], undefined);
  assert.equal(headers['x-api-access-key'], undefined);
  assert.deepEqual(jsonBody(calls[0].init), {
    user: { uid: 'subdeck' },
    req_params: {
      text: '你好😀',
      speaker: 'zh_male_other_bigtts',
      audio_params: { format: 'mp3', sample_rate: 24000 },
    },
  });
  assertAudioResponse(res, Buffer.concat([first, second]));
  assert.equal(usageOf(usage).detail.units.characters, 3);
});

test('volcengine-v3：legacy 双头、组合 Key 取第二段、opus 映射与请求体无 OpenAI 字段', async () => {
  const legacy = providerResource('volcengine-v3', { authMode: 'legacy' });
  let calls = stubFetch(() => ndjson([ndjsonLine(AUDIO), V3_END]));
  const res = await speechRequest({
    agg: aggregate([legacy]),
    body: { input: 'hi', response_format: 'opus', voice: 'zh_male_other_bigtts' },
  });
  let headers = calls[0].init.headers;
  assert.equal(headers['x-api-app-id'], 'appid-test');
  assert.equal(headers['x-api-access-key'], 'token-test');
  assert.equal(headers['x-api-key'], undefined);
  assert.equal(headers.authorization, undefined);
  assert.equal(jsonBody(calls[0].init).req_params.audio_params.format, 'ogg_opus');
  assert.equal(res.headers['content-type'], 'audio/ogg');
  assert.ok(!('model' in jsonBody(calls[0].init).req_params));

  const composite = providerResource('volcengine-v3', {}, { key: 'appid-test|token-test' });
  calls = stubFetch(() => ndjson([ndjsonLine(AUDIO), V3_END]));
  await speechRequest({ agg: aggregate([composite]), body: { input: 'hi' } });
  headers = calls[0].init.headers;
  assert.equal(headers['x-api-key'], 'token-test');
  assert.equal(headers.authorization, undefined);
  assert.match(
    headers['x-api-request-id'],
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  );

  const invalid = providerResource('volcengine-v3', { authMode: 'legacy' }, {
    key: 'single-key',
  });
  const invalidCalls = stubFetch(() => {
    throw new Error('非法 legacy Key 不应触达上游');
  });
  await assert.rejects(
    speechRequest({ agg: aggregate([invalid]), body: { input: 'hi' } }),
    (err) => err instanceof AiUpstreamError && err.status === 502
  );
  assert.equal(invalidCalls.length, 0);
});

test('volcengine-v3 音色：请求优先、defaultVoice 回退、2.0 别名回落与 1.0 映射', () => {
  const resolve = (typeConfig, body) =>
    resolveTtsRequest({ ai: { model: 'volc-v3-model', typeConfig } }, body);

  assert.equal(
    resolve({ provider: 'volcengine-v3' }, { input: 'hi', voice: 'zh_male_other_bigtts' }).voice,
    'zh_male_other_bigtts'
  );
  assert.equal(
    resolve(
      { provider: 'volcengine-v3', defaultVoice: 'zh_female_custom_bigtts' },
      { input: 'hi' }
    ).voice,
    'zh_female_custom_bigtts'
  );
  assert.equal(
    resolve({ provider: 'volcengine-v3' }, { input: 'hi' }).voice,
    TTS_DEFAULT_VOICE
  );
  assert.equal(
    resolve({ provider: 'volcengine-v3' }, { input: 'hi', voice: 'alloy' }).voice,
    TTS_DEFAULT_VOICE,
    '2.0 资源的 OpenAI 别名必须回落到 2.0 默认音色'
  );
  assert.equal(
    resolve(
      {
        provider: 'volcengine-v3',
        defaultVoice: 'zh_female_custom_bigtts',
        resourceId: 'seed-tts-2.0',
      },
      { input: 'hi', voice: 'shimmer' }
    ).voice,
    'zh_female_custom_bigtts'
  );
  assert.throws(
    () =>
      resolve(
        {
          provider: 'volcengine-v3',
          defaultVoice: 'zh_male_x_mars_bigtts',
          resourceId: 'seed-tts-2.0',
        },
        { input: 'hi', voice: 'alloy' }
      ),
    (err) => err instanceof HttpError && err.status === 502
  );
  assert.equal(
    resolve(
      { provider: 'volcengine-v3', resourceId: 'seed-tts-1.0-concurr' },
      { input: 'hi', voice: 'alloy' }
    ).voice,
    'zh_male_M392_conversation_wvae_bigtts'
  );
  assert.equal(
    resolve(
      { provider: 'volcengine-v3', resourceId: 'seed-tts-1.0-concurr' },
      { input: 'hi', voice: 'zh_female_unknown_uranus_bigtts' }
    ).voice,
    'zh_female_unknown_uranus_bigtts'
  );

  // v1 的六个别名始终映射；未知音色原样透传。
  assert.equal(
    resolve({ provider: 'volcengine-v1' }, { input: 'hi', voice: 'nova' }).voice,
    'zh_female_shuangkuaisisi_mars_bigtts'
  );
  assert.equal(
    resolve({ provider: 'volcengine-v1' }, { input: 'hi', voice: 'zh_male_custom_bigtts' }).voice,
    'zh_male_custom_bigtts'
  );

  // openai 允许缺省 voice；azure/v1/v3/minimax 没有默认音色时 400。
  assert.equal(
    resolve({ provider: 'openai' }, { input: 'hi' }).voice,
    ''
  );
  for (const provider of ['azure', 'volcengine-v1', 'volcengine-v3', 'minimax']) {
    if (provider === 'volcengine-v3') continue;
    assert.throws(
      () =>
        resolveTtsRequest(
          { ai: { model: 'm', typeConfig: { provider } } },
          { input: 'hi' }
        ),
      (err) => err instanceof HttpError && (err.status === 400 || err.status === 502),
      provider
    );
  }
});

test('minimax：Bearer、请求映射、hex 响应与 usage_characters 计费', async () => {
  const resource = providerResource('minimax', {
    defaultVoice: 'female-shaonv',
    format: 'mp3',
    sampleRate: 16000,
  });
  const usage = [];
  const calls = stubFetch(() =>
    textResponse({
      base_resp: { status_code: 0 },
      data: { audio: AUDIO.toString('hex') },
      extra_info: { usage_characters: 15 },
    })
  );
  const res = await speechRequest({
    agg: aggregate([resource]),
    body: { model: 'client-model', input: 'hi', speed: 1.2, emotion: 'happy' },
    onUsage: (value) => usage.push(value),
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://1.1.1.1/v1/t2a_v2');
  assert.equal(calls[0].init.headers.authorization, `Bearer ${UPSTREAM_KEY}`);
  assert.deepEqual(jsonBody(calls[0].init), {
    model: 'speech-01-turbo',
    text: 'hi',
    stream: false,
    voice_setting: {
      voice_id: 'female-shaonv',
      speed: 1.2,
      vol: 1,
      pitch: 0,
    },
    audio_setting: {
      format: 'mp3',
      sample_rate: 16000,
      channel: 1,
    },
  });
  assertAudioResponse(res, AUDIO);
  assert.equal(usageOf(usage).detail.units.characters, 15);

  // usage_characters 缺失/非正数回退输入码点；format=pcm 时 content-type 跟随。
  const fallback = providerResource('minimax', { defaultVoice: 'female-shaonv', format: 'pcm' });
  const fallbackCalls = stubFetch(() =>
    textResponse({ data: { audio: AUDIO.toString('hex') } })
  );
  const fallbackUsage = [];
  const fallbackRes = await speechRequest({
    agg: aggregate([fallback]),
    body: { input: '你好😀' },
    onUsage: (value) => fallbackUsage.push(value),
  });
  assert.equal(fallbackCalls.length, 1);
  assert.equal(fallbackRes.headers['content-type'], 'application/octet-stream');
  assert.equal(usageOf(fallbackUsage).detail.units.characters, 3);

  const missingVoice = providerResource('minimax');
  const missingCalls = stubFetch(() => {
    throw new Error('缺 voice 不应触达上游');
  });
  await assert.rejects(
    speechRequest({ agg: aggregate([missingVoice]), body: { input: 'hi' } }),
    (err) => err instanceof HttpError && err.status === 400
  );
  assert.equal(missingCalls.length, 0);
});

test('minimax：URL 返回 302、base_resp 错误映射与非法 hex', async () => {
  const resource = providerResource('minimax', { defaultVoice: 'female-shaonv' });
  const audioUrl = 'https://cdn.example.com/audio/1.mp3?sig=abc';
  stubFetch(() => textResponse({ data: { audio: audioUrl } }));
  const usage = [];
  const res = await speechRequest({
    agg: aggregate([resource]),
    body: { input: 'hi' },
    onUsage: (value) => usage.push(value),
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.location, audioUrl);
  assert.equal(res.headers['content-length'], '0');
  assert.equal(Buffer.concat(res.chunks).length, 0);
  assert.equal(usageOf(usage).detail.units.characters, 2);

  const cases = [
    [{ base_resp: { status_code: 1004, status_msg: 'invalid api key' } }, 502],
    [{ base_resp: { status_code: 1002, status_msg: 'rate limit exceeded' } }, 429],
    [{ base_resp: { status_code: 1001, status_msg: 'text too long' } }, 400],
    [{ data: { audio: 'zzzz' } }, 502],
    [{ data: {} }, 502],
  ];
  for (const [payload, status] of cases) {
    stubFetch(() => textResponse(payload));
    const failureUsage = [];
    const failureRes = fakeRes();
    await assert.rejects(
      speechRequest({
        agg: aggregate([resource]),
        body: { input: 'hi' },
        onUsage: (value) => failureUsage.push(value),
        res: failureRes,
      }),
      (err) => err instanceof AiUpstreamError && err.status === status,
      JSON.stringify(payload)
    );
    assert.equal(failureRes.status, 0);
    assert.equal(failureUsage.length, 0);
  }
});

test('volcengine-v3：NDJSON 失败、错误码与 HTTP 错误均不返回半截音频', async () => {
  const agg = aggregate([providerResource('volcengine-v3')]);
  const cases = [
    ['缺结束标记', [ndjsonLine(Buffer.from('partial'))], 502],
    ['空音频', [JSON.stringify({ code: 0, data: '' }), V3_END], 502],
    ['非法 JSON', [ndjsonLine(AUDIO), '{not json', V3_END], 502],
    ['非法 base64', [JSON.stringify({ code: 0, data: '!!!' }), V3_END], 502],
    ['文本超限', [JSON.stringify({ code: 40402003, message: 'text too long' })], 400],
    ['配额', [JSON.stringify({ code: 45000000, message: 'quota exceeded' })], 429],
    ['服务端', [JSON.stringify({ code: 55000000, message: 'internal' })], 502],
  ];
  for (const [label, lines, status] of cases) {
    stubFetch(() => ndjson(lines));
    const usage = [];
    const res = fakeRes();
    await assert.rejects(
      speechRequest({
        agg,
        body: { input: 'hi' },
        onUsage: (value) => usage.push(value),
        res,
      }),
      (err) => err instanceof AiUpstreamError && err.status === status,
      label
    );
    assert.equal(res.status, 0, `${label}：不得先写 200`);
    assert.equal(res.chunks.length, 0, `${label}：不得返回半截音频`);
    assert.equal(usage.length, 0, `${label}：失败不得计费`);
  }

  for (const [upstreamStatus, status] of [[401, 502], [403, 502], [404, 502], [429, 429], [500, 502]]) {
    stubFetch(() =>
      textResponse({ error: `upstream rejected ${VOLC_KEY}` }, upstreamStatus, {
        ...(upstreamStatus === 429 ? { 'retry-after': '3' } : {}),
      })
    );
    await assert.rejects(
      speechRequest({ agg, body: { input: 'hi' } }),
      (err) =>
        err instanceof AiUpstreamError &&
        err.status === status &&
        !err.message.includes(VOLC_KEY) &&
        !String(err.detail || '').includes(VOLC_KEY) &&
        !String(err.detail || '').includes('token-test'),
      `HTTP ${upstreamStatus}`
    );
  }
});

test('统一上限：300 码点、空输入、音频/原始/单行上限与超时', async () => {
  assert.equal(TTS_MAX_INPUT_CODEPOINTS, 300);
  assert.equal(TTS_MAX_AUDIO_BYTES, 32 * 1024 * 1024);
  assert.equal(TTS_MAX_RESPONSE_BYTES, 48 * 1024 * 1024);
  assert.equal(TTS_MAX_LINE_BYTES, 8 * 1024 * 1024);
  assert.deepEqual(TTS_PROVIDERS, [
    'openai',
    'azure',
    'volcengine-v1',
    'volcengine-v3',
    'minimax',
  ]);

  const agg = aggregate([providerResource('volcengine-v3')]);
  let calls = stubFetch(() => ndjson([ndjsonLine(Buffer.from('ok')), V3_END]));
  await speechRequest({ agg, body: { input: '你'.repeat(300) } });
  assert.equal(calls.length, 1);
  assert.equal(jsonBody(calls[0].init).req_params.text, '你'.repeat(300));

  for (const body of [
    { input: '你'.repeat(301) },
    { input: '' },
    { input: '   ' },
    { input: 123 },
    { input: 'hi', voice: 'v'.repeat(129) },
  ]) {
    const before = calls.length;
    await assert.rejects(
      speechRequest({ agg, body }),
      (err) => err instanceof HttpError && err.status === 400,
      JSON.stringify(body).slice(0, 60)
    );
    assert.equal(calls.length, before, '非法入参不得触达上游');
  }

  const line = ndjsonLine(Buffer.alloc(9, 1));
  for (const options of [
    { maxAudioBytes: 8 },
    { maxRawBytes: 16 },
    { maxLineBytes: 4 },
  ]) {
    await assert.rejects(
      collectVolcTtsAudio(ndjson([line, V3_END]), options),
      (err) => err instanceof AiUpstreamError && err.status === 502
    );
  }

  const stalled = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from(`${ndjsonLine(Buffer.from('ID3'))}\n`));
        // 故意不 close：模拟上游在音频后停止发送。
      },
    }),
    { status: 200, headers: { 'content-type': 'application/x-ndjson' } }
  );
  const started = Date.now();
  await assert.rejects(
    collectVolcTtsAudio(stalled, { timeoutMs: 40 }),
    (err) => err instanceof AiUpstreamError && err.status === 504 && /超时/.test(err.message)
  );
  assert.ok(Date.now() - started < 2000);
});

test('统一上限：客户端中断返回 499 且不计费、不写响应', async () => {
  const agg = aggregate([providerResource('volcengine-v3')]);
  const controller = new AbortController();
  stubFetch(() => {
    controller.abort();
    return ndjson([ndjsonLine(Buffer.from('abc')), V3_END]);
  });
  const usage = [];
  const res = fakeRes();
  await assert.rejects(
    speechRequest({
      agg,
      body: { input: 'hi' },
      signal: controller.signal,
      res,
      onUsage: (value) => usage.push(value),
    }),
    (err) => err instanceof HttpError && err.status === 499
  );
  assert.equal(res.status, 0);
  assert.equal(usage.length, 0);
});

test('故障转移：首个模型失败后只对成功音频计费一次', async () => {
  const broken = providerResource('volcengine-v3', {}, { model: 'v3-broken' });
  const healthy = providerResource('volcengine-v3', {}, { model: 'v3-healthy' });
  const calls = stubFetch(({ index }) =>
    index === 0
      ? ndjson([ndjsonLine(Buffer.from('partial'))])
      : ndjson([ndjsonLine(AUDIO), V3_END])
  );
  const usage = [];
  const res = await speechRequest({
    agg: aggregate([broken, healthy]),
    body: { input: '你好' },
    onUsage: (value) => usage.push(value),
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(Buffer.concat(res.chunks), AUDIO);
  const entry = usageOf(usage);
  assert.equal(entry.upstreamModel, 'v3-healthy');
  assert.equal(entry.detail.units.characters, 2);
});

test('连接测试：openai/azure/v1/v3/minimax 成功判定与失败脱敏', async () => {
  const cases = [
    {
      provider: 'openai',
      response: () => binaryResponse(),
      url: 'https://1.1.1.1/v1/audio/speech',
      check: (call) => {
        assert.equal(call.init.headers.authorization, `Bearer ${UPSTREAM_KEY}`);
        assert.deepEqual(jsonBody(call.init), {
          model: 'tts-model',
          input: '你好',
          response_format: 'mp3',
          voice: 'alloy',
        });
      },
    },
    {
      provider: 'azure',
      response: () => binaryResponse(),
      url: 'https://1.1.1.1/openai/deployments/azure-deploy/audio/speech?api-version=2024-02-15-preview',
      check: (call) => {
        assert.equal(call.init.headers['api-key'], UPSTREAM_KEY);
        assert.equal(call.init.headers.authorization, undefined);
        assert.equal(jsonBody(call.init).model, undefined);
        assert.equal(jsonBody(call.init).input, '你好');
      },
    },
    {
      provider: 'volcengine-v1',
      response: () => textResponse({ code: 3000, data: AUDIO.toString('base64') }),
      url: 'https://1.1.1.1/api/v1/tts',
      check: (call) => {
        assert.equal(call.init.headers.authorization, 'Bearer;token-test');
        assert.equal(jsonBody(call.init).request.text, '你好');
      },
    },
    {
      provider: 'volcengine-v3',
      response: () => ndjson([ndjsonLine(AUDIO), V3_END]),
      url: 'https://1.1.1.1/api/v3/tts/unidirectional',
      check: (call) => {
        assert.equal(call.init.headers['x-api-key'], 'token-test');
        assert.equal(jsonBody(call.init).req_params.text, '你好');
      },
    },
    {
      provider: 'minimax',
      response: () =>
        textResponse({ data: { audio: AUDIO.toString('hex') } }),
      url: 'https://1.1.1.1/v1/t2a_v2',
      check: (call) => {
        assert.equal(call.init.headers.authorization, `Bearer ${UPSTREAM_KEY}`);
        assert.equal(jsonBody(call.init).text, '你好');
      },
    },
  ];

  for (const item of cases) {
    const resource = providerResource(
      item.provider,
      item.provider === 'volcengine-v1' || item.provider === 'minimax'
        ? { defaultVoice: 'zh_male_custom_bigtts' }
        : item.provider === 'azure'
          ? { defaultVoice: 'alloy' }
          : {}
    );
    const calls = stubFetch(item.response);
    const result = await testAiUpstream({ resource, ai: resource.ai });
    assert.equal(calls.length, 1, item.provider);
    assert.equal(calls[0].url, item.url, item.provider);
    item.check(calls[0]);
    assert.equal(result.ok, true, item.provider);
    assert.equal(result.results[0].audioBytes, AUDIO.length, item.provider);
  }

  const broken = providerResource('volcengine-v3');
  stubFetch(() => ndjson([ndjsonLine(AUDIO)]));
  await assert.rejects(
    () => testAiUpstream({ resource: broken, ai: broken.ai }),
    (err) =>
      err instanceof HttpError &&
      err.status === 502 &&
      !err.message.includes(VOLC_KEY) &&
      !err.message.includes('token-test') &&
      /测试失败/.test(err.message)
  );
});

test('resolveTtsProvider：旧资源按 openai、旧 volc-tts 端点归一、未知 provider 502', () => {
  assert.equal(resolveTtsProvider({ typeConfig: {} }), 'openai');
  assert.equal(resolveTtsProvider({ typeConfig: { provider: 'minimax' } }), 'minimax');
  assert.equal(
    resolveTtsProvider({
      typeConfig: {},
      endpoints: [
        { type: 'volc-tts', path: '/api/v3/tts/unidirectional', method: 'POST' },
      ],
    }),
    'volcengine-v3'
  );
  assert.throws(
    () => resolveTtsProvider({ typeConfig: { provider: 'unknown-vendor' } }),
    (err) => err instanceof HttpError && err.status === 502
  );
});

test('常量与默认值：五 provider 默认参数保持契约', () => {
  assert.equal(TTS_DEFAULT_VOICE, 'zh_female_xiaohe_uranus_bigtts');
  assert.equal(TTS_DEFAULT_RESOURCE_ID, 'seed-tts-2.0');
  assert.equal(TTS_DEFAULT_SAMPLE_RATE, 24000);
  assert.equal(TTS_DEFAULT_FORMAT, 'mp3');
  assert.equal(TTS_DEFAULT_CLUSTER, 'volcano_tts');
  assert.equal(TTS_DEFAULT_AZURE_API_VERSION, '2024-02-15-preview');
});

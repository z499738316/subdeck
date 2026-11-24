import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-tts-audition-'));
process.env.DATA_DIR = dataDir;

const {
  TTS_TEST_AUDIO_MAX_BYTES,
  TTS_TEST_AUDIO_TEXT,
  handleAudioSpeechRequest,
  resetAiGatewayState,
  testAiUpstream,
} = await import('../src/modules/ai-gateway/service.js');
const { db, insertResource } = await import('../src/db.js');
const { encryptSecret } = await import('../src/infra/crypto.js');
const { HttpError } = await import('../src/errors.js');

const UPSTREAM_KEY = 'audition-upstream-key-not-real';
const VOLC_KEY = 'appid-audition|token-test';
const V3_VOICE = 'zh_female_xiaohe_uranus_bigtts';
// 可解码的最小音频：ID3v2 头 + MPEG 帧头 + 少量帧数据，不用随机字节冒充。
const AUDIO = Buffer.from('49443304000000000000fffb906400000000', 'hex');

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
function addResource({
  modelType = 'tts',
  model,
  endpoints,
  typeConfig = {},
  key = UPSTREAM_KEY,
  auth = 'auto',
}) {
  counter += 1;
  return insertResource({
    slug: `audition-${counter}`,
    name: `试听 ${counter}`,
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
  return addResource({
    model: options.model || PROVIDER_MODELS[provider],
    endpoints: [
      {
        type: 'audio-speech',
        path: options.path || PROVIDER_PATHS[provider],
        method: 'POST',
      },
    ],
    typeConfig: { provider, ...typeConfig },
    key: options.key === undefined
      ? (provider === 'volcengine-v1' ? VOLC_KEY : provider === 'volcengine-v3' ? 'token-test' : UPSTREAM_KEY)
      : options.key,
    auth: options.auth || 'auto',
  });
}

function aggregate(resources, config = {}) {
  return {
    id: 900 + counter,
    name: '试听聚合',
    slug: 'audition-gw',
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

function ndjson(lines) {
  const text = Array.isArray(lines) ? lines.join('\n') : String(lines);
  return new Response(byteStream(Buffer.from(text, 'utf8')), {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson' },
  });
}

function ndjsonLine(buffer) {
  return JSON.stringify({ code: 0, data: buffer.toString('base64') });
}

const V3_END = JSON.stringify({ code: 20000000, data: null });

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

function dbCounts() {
  return {
    usage: db.prepare('SELECT COUNT(*) AS n FROM ai_usage_counters').get().n,
    audit: db.prepare('SELECT COUNT(*) AS n FROM audit_logs').get().n,
    versions: db.prepare('SELECT COUNT(*) AS n FROM resource_versions').get().n,
  };
}

function resourceRow(id) {
  return db.prepare('SELECT * FROM resources WHERE id = ?').get(id);
}

function assertSanitized(err) {
  assert.ok(!err.message.includes(UPSTREAM_KEY), '错误不得包含测试 Key');
  assert.ok(!err.message.includes('token-test'), '错误不得包含 token 片段');
  assert.ok(!/Authorization/i.test(err.message), '错误不得包含 Authorization');
  assert.ok(!/data:audio/i.test(err.message), '错误不得包含音频 data URL');
}

function assertNoSecrets(value, label = '') {
  const text = JSON.stringify(value);
  assert.ok(!text.includes(UPSTREAM_KEY), `${label} 结果不得包含测试 Key`);
  assert.ok(!text.includes('token-test'), `${label} 结果不得包含 token 片段`);
  assert.ok(!/authorization/i.test(text), `${label} 结果不得包含 Authorization`);
}

function buildTtsAuditionCases() {
  return [
    {
      name: 'openai（无 defaultVoice → alloy）',
      provider: 'openai',
      typeConfig: {},
      response: () => binaryResponse(AUDIO, { 'content-type': 'audio/mpeg; charset=binary' }),
      check: (body) => {
        assert.equal(body.input, TTS_TEST_AUDIO_TEXT);
        assert.equal(body.voice, 'alloy');
        assert.equal(body.response_format, 'mp3');
      },
    },
    {
      name: 'azure（使用 defaultVoice）',
      provider: 'azure',
      typeConfig: { defaultVoice: 'amber' },
      response: () => binaryResponse(AUDIO),
      check: (body) => {
        assert.equal(body.input, TTS_TEST_AUDIO_TEXT);
        assert.equal(body.voice, 'amber');
        assert.equal(body.model, undefined);
      },
    },
    {
      name: 'volcengine-v1（defaultVoice）',
      provider: 'volcengine-v1',
      typeConfig: { defaultVoice: 'zh_male_custom_bigtts' },
      response: () => textResponse({ code: 3000, data: AUDIO.toString('base64') }),
      check: (body) => {
        assert.equal(body.request.text, TTS_TEST_AUDIO_TEXT);
        assert.equal(body.audio.voice_type, 'zh_male_custom_bigtts');
      },
    },
    {
      name: 'volcengine-v3（defaultVoice）',
      provider: 'volcengine-v3',
      typeConfig: { defaultVoice: V3_VOICE },
      response: () => ndjson([ndjsonLine(AUDIO), V3_END]),
      check: (body) => {
        assert.equal(body.req_params.text, TTS_TEST_AUDIO_TEXT);
        assert.equal(body.req_params.speaker, V3_VOICE);
      },
    },
    {
      name: 'minimax（defaultVoice）',
      provider: 'minimax',
      typeConfig: { defaultVoice: 'zh_female_xiaohe_uranus_bigtts' },
      response: () => textResponse({ data: { audio: AUDIO.toString('hex') } }),
      check: (body) => {
        assert.equal(body.text, TTS_TEST_AUDIO_TEXT);
        assert.equal(body.voice_setting.voice_id, 'zh_female_xiaohe_uranus_bigtts');
      },
    },
  ];
}

async function runTtsAuditionCases(cases) {
  for (const item of cases) {
    const resource = providerResource(item.provider, item.typeConfig);
    const calls = stubFetch(item.response);
    const result = await testAiUpstream({ resource, ai: resource.ai });

    assert.equal(calls.length, 1, item.name);
    item.check(jsonBody(calls[0].init));
    assert.equal(result.ok, true, item.name);
    assert.equal(typeof result.audio, 'string', item.name);
    assert.ok(!result.audio.startsWith('data:'), `${item.name} 的 audio 不得带 data: 前缀`);
    assert.ok(!/[\r\n]/.test(result.audio), `${item.name} 的 audio 不得换行`);
    assert.deepEqual(Buffer.from(result.audio, 'base64'), AUDIO, item.name);
    assert.equal(result.audioContentType, 'audio/mpeg', item.name);
    assert.equal(result.audioBytes, AUDIO.length, item.name);
    assert.equal(result.results[0].audioBytes, result.audioBytes, item.name);
    assert.equal(result.audioError, undefined, item.name);
    assertNoSecrets(result, item.name);
  }
}

test('AUD-01 五 provider 连接测试返回可试听音频、固定短句与 defaultVoice', async () => {
  assert.equal(TTS_TEST_AUDIO_TEXT, '你好，这是 Subdeck TTS 试听');
  assert.equal([...TTS_TEST_AUDIO_TEXT].length, 20, '固定短句必须恰好 20 个 Unicode 码点');
  assert.equal(TTS_TEST_AUDIO_MAX_BYTES, 2 * 1024 * 1024);

  await runTtsAuditionCases(buildTtsAuditionCases());
});

test('AUD-03 解码后超过 2MiB：HTTP 200 + audioError，不返回半截 Base64', async () => {
  const big = Buffer.alloc(TTS_TEST_AUDIO_MAX_BYTES + 1, 0x49);
  const resource = providerResource('openai');
  const calls = stubFetch(() => binaryResponse(big));
  const result = await testAiUpstream({ resource, ai: resource.ai });

  assert.equal(calls.length, 1);
  assert.equal(result.ok, true, '连接本身成功，仍是 200');
  assert.equal(typeof result.audio, 'undefined', '超限不得返回 audio');
  assert.equal(typeof result.audioContentType, 'undefined', '超限不得返回 audioContentType');
  assert.equal(result.audioBytes, 2097153);
  assert.equal(result.audioBytes, TTS_TEST_AUDIO_MAX_BYTES + 1);
  assert.deepEqual(result.audioError, { code: 'tts_test_audio_too_large' });
  assert.equal(result.results[0].audioBytes, result.audioBytes);
  assertNoSecrets(result, 'AUD-03');

  // 边界值 2MiB 必须成功返回 audio（不能误判超限）。
  const boundaryResource = providerResource('openai');
  const boundary = Buffer.alloc(TTS_TEST_AUDIO_MAX_BYTES, 0x49);
  stubFetch(() => binaryResponse(boundary));
  const boundaryResult = await testAiUpstream({ resource: boundaryResource, ai: boundaryResource.ai });
  assert.equal(boundaryResult.ok, true);
  assert.equal(boundaryResult.audioBytes, TTS_TEST_AUDIO_MAX_BYTES);
  assert.equal(boundaryResult.audioError, undefined);
  assert.deepEqual(Buffer.from(boundaryResult.audio, 'base64'), boundary);
});

test('AUD-04 空音频：openai 空二进制与 v3 只有结束码均 502 tts_test_audio_empty', async () => {
  const before = dbCounts();

  const openai = providerResource('openai');
  stubFetch(
    () =>
      new Response(new Uint8Array(0), {
        status: 200,
        headers: { 'content-type': 'audio/mpeg', 'content-length': '0' },
      })
  );
  await assert.rejects(
    () => testAiUpstream({ resource: openai, ai: openai.ai }),
    (err) =>
      err instanceof HttpError &&
      err.status === 502 &&
      err.extra?.code === 'tts_test_audio_empty'
  );

  const v3 = providerResource('volcengine-v3', { defaultVoice: V3_VOICE });
  stubFetch(() => ndjson([V3_END]));
  await assert.rejects(
    () => testAiUpstream({ resource: v3, ai: v3.ai }),
    (err) => {
      assertSanitized(err);
      return err instanceof HttpError &&
        err.status === 502 &&
        err.extra?.code === 'tts_test_audio_empty';
    }
  );

  const v1 = providerResource('volcengine-v1', { defaultVoice: 'zh_male_custom_bigtts' });
  stubFetch(() => textResponse({ code: 3000, data: '' }));
  await assert.rejects(
    () => testAiUpstream({ resource: v1, ai: v1.ai }),
    (err) =>
      err instanceof HttpError &&
      err.status === 502 &&
      err.extra?.code === 'tts_test_audio_empty'
  );

  const minimax = providerResource('minimax', { defaultVoice: V3_VOICE });
  stubFetch(() => textResponse({ data: {} }));
  await assert.rejects(
    () => testAiUpstream({ resource: minimax, ai: minimax.ai }),
    (err) =>
      err instanceof HttpError &&
      err.status === 502 &&
      err.extra?.code === 'tts_test_audio_empty'
  );

  assert.deepEqual(dbCounts(), before, '空音频不得写用量/审计/版本');
});

test('AUD-05 解码失败：v1/v3/minimax 非法数据与 openai 200 JSON 均 502 tts_test_audio_invalid', async () => {
  const before = dbCounts();
  const cases = [
    {
      name: 'v1 非法 base64',
      resource: () => providerResource('volcengine-v1', { defaultVoice: 'zh_male_custom_bigtts' }),
      response: () => textResponse({ code: 3000, data: 'not-base64!!' }),
    },
    {
      name: 'v3 NDJSON 非法 base64',
      resource: () => providerResource('volcengine-v3', { defaultVoice: V3_VOICE }),
      response: () => ndjson([JSON.stringify({ code: 0, data: '***' }), V3_END]),
    },
    {
      name: 'minimax 非法 hex',
      resource: () => providerResource('minimax', { defaultVoice: V3_VOICE }),
      response: () => textResponse({ data: { audio: 'zz' } }),
    },
    {
      name: 'openai 200 JSON content-type',
      resource: () => providerResource('openai'),
      response: () =>
        new Response(JSON.stringify({ error: { message: 'not audio' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    },
  ];

  for (const item of cases) {
    const resource = item.resource();
    stubFetch(item.response);
    await assert.rejects(
      () => testAiUpstream({ resource, ai: resource.ai }),
      (err) => {
        assertSanitized(err);
        assert.ok(err instanceof HttpError, item.name);
        assert.equal(err.status, 502, item.name);
        assert.equal(err.extra?.code, 'tts_test_audio_invalid', item.name);
        assert.equal(typeof err.extra?.audio, 'undefined', item.name);
        return true;
      }
    );
  }

  assert.deepEqual(dbCounts(), before, '解码失败不得写用量/审计/版本');
});

test('AUD-06 测试成功不写用量/审计/版本，资源行与测试前一致', async () => {
  const resource = providerResource('openai');
  const beforeCounts = dbCounts();
  const beforeRow = JSON.stringify(resourceRow(resource.id));

  stubFetch(() => binaryResponse());
  const result = await testAiUpstream({ resource, ai: resource.ai });

  assert.equal(result.ok, true);
  assert.equal(typeof result.audio, 'string');
  assert.deepEqual(dbCounts(), beforeCounts, '测试成功不得写 ai_usage_counters/audit_logs/resource_versions');
  assert.equal(JSON.stringify(resourceRow(resource.id)), beforeRow, '资源行不得变化');
});

test('AUD-07 非 TTS 类型不新增任何 audio 字段', async () => {
  const resource = addResource({
    modelType: 'chat',
    endpoints: [{ type: 'openai', path: '/v1/chat/completions', method: 'POST' }],
    typeConfig: {},
  });
  stubFetch(() =>
    textResponse({ choices: [{ message: { role: 'assistant', content: 'pong' } }] })
  );
  const result = await testAiUpstream({ resource, ai: resource.ai });

  assert.equal(result.ok, true);
  assert.equal(typeof result.audio, 'undefined');
  assert.equal(typeof result.audioContentType, 'undefined');
  assert.equal(typeof result.audioBytes, 'undefined');
  assert.equal(result.results[0].audioBytes, undefined);
});

test('AUD-08 管理员测试路由仍要求鉴权（静态断言）', () => {
  const source = fs.readFileSync(
    new URL('../src/http/routes/previews.js', import.meta.url),
    'utf8'
  );
  assert.ok(
    source.includes(
      "{ method: 'POST', path: '/api/ai/models/test', auth: true, handler: handleTestAiModel }"
    ),
    'POST /api/ai/models/test 必须保持 auth: true'
  );
});

test('AUD-10 公开 /cc 音频路径保持二进制契约，测试不写用量记录', async () => {
  const resource = providerResource('openai');
  const before = dbCounts();
  stubFetch(() => binaryResponse(AUDIO));
  const res = await speechRequest({
    agg: aggregate([resource]),
    body: { input: '你好', voice: 'alloy', response_format: 'mp3' },
  });

  assert.equal(res.status, 200);
  assert.equal(res.headers['content-type'], 'audio/mpeg');
  assert.equal(res.headers['content-length'], String(AUDIO.length));
  assert.equal(res.headers['cache-control'], 'no-store');
  assert.deepEqual(Buffer.concat(res.chunks), AUDIO, '公开路径仍返回纯二进制音频');
  assert.deepEqual(dbCounts(), before, '试听/测试不得产生用量记录');
});

/*
 * normalizeAiModelConfig 特征测试用例矩阵（S4-4）。
 *
 * 只描述输入：每个用例 { id, input, existing, opts }，由测试文件调用 base 已导出的
 * normalizeAiModelConfig(input, existing, opts)。normalizeAiPricing / normalizeAiTypeConfig
 * 未导出，经 normalizeAiModelConfig 间接覆盖。所有密钥、地址都是假值，不联网。
 */

export const FAKE_KEY = 'sk-s44-fake-0001';
export const FAKE_KEY_SPACED = 'sk-s44 fake-0002';
export const FAKE_KEY_LONG = `sk-s44-long-${'k'.repeat(4085)}`;
export const BASE_URL = 'https://api.example.test';
export const MODEL_TYPES = [
  'chat',
  'embedding',
  'rerank',
  'tts',
  'asr',
  'image',
  'video',
  'moderation',
];

const TYPE_CONFIGS = {
  chat: undefined,
  embedding: { dimensions: 1024, maxInputTokens: '8192' },
  rerank: { maxDocuments: 100 },
  tts: { provider: 'OpenAI', defaultVoice: ' alloy ', format: 'MP3', sampleRate: '24000' },
  asr: { languages: ['zh', ' en ', 'zh', ''], formats: ['MP3', 'wav', 'mp3'], diarization: true },
  image: { sizes: ['1024x1024', '512x512'], maxImages: 4 },
  video: { durations: [5, '10', 5], sizes: ['720p'] },
  moderation: { categories: ['hate', 'violence'] },
};

const CAPABILITIES = {
  chat: ['text', 'vision', 'tool_call', 'text'],
  embedding: ['text'],
  rerank: ['text'],
  tts: ['text', 'audio_out'],
  asr: ['audio_in', 'text'],
  image: ['text', 'image_out'],
  video: ['text', 'video_out'],
  moderation: ['text'],
};

const PER_UNIT = {
  tts: 'characters',
  asr: 'audio_seconds',
  image: 'images',
  video: 'video_seconds',
};

function validInput(type) {
  const input = {
    modelType: type,
    baseUrl: BASE_URL,
    model: `s44-${type}-model`,
    apiKey: FAKE_KEY,
    capabilities: CAPABILITIES[type],
    limits: { maxConcurrency: 4, rpm: '60' },
    pricing: { enabled: true, inputPrice: '2', outputPrice: '8.5', multiplier: '1.2' },
  };
  if (TYPE_CONFIGS[type]) input.typeConfig = TYPE_CONFIGS[type];
  if (PER_UNIT[type]) {
    input.pricing = { enabled: true, mode: 'per_unit', unit: PER_UNIT[type], unitPrice: '0.3' };
  }
  return input;
}

export function existingFor(type, extra = {}) {
  return {
    protocol: 'openai',
    baseUrl: 'https://old.example.test/v1',
    model: `s44-${type}-old`,
    modelType: type,
    capabilities: ['text'],
    typeConfig: type === 'tts' ? { provider: 'minimax', format: 'wav' } : {},
    limits: { rpm: 10 },
    auth: 'auto',
    thinkingPolicy: 'never',
    allowPrivate: true,
    hasKey: true,
    pricing: {
      mode: 'per_request',
      expression: 'p * 3',
      input: 1,
      output: 2,
      cacheWrite: 3,
      cacheRead: 4,
      request: 0.05,
      multiplier: 2,
      unit: 'requests',
      unitSize: 1,
      unitPrice: 0.7,
      configured: true,
    },
    budget: { enabled: true, dailyTokens: 100, monthlyTokens: null, dailyCost: null },
    keyStrategy: 'first',
    ...extra,
  };
}

function modelTypeCases() {
  const cases = [];
  for (const type of MODEL_TYPES) {
    cases.push({ id: `M-${type}-new`, input: validInput(type) });
    cases.push({
      id: `M-${type}-min`,
      input: { modelType: type, baseUrl: BASE_URL, model: 'm', apiKey: FAKE_KEY },
    });
    cases.push({ id: `M-${type}-existing`, input: {}, existing: existingFor(type) });
    cases.push({
      id: `M-${type}-existing-partial`,
      input: { model: ' renamed ', pricing: { inputPrice: '3' } },
      existing: existingFor(type, { endpoints: undefined }),
      opts: { requireKey: false },
    });
  }
  return cases;
}

function modelTypeErrorCases() {
  const base = { baseUrl: BASE_URL, model: 'm', apiKey: FAKE_KEY };
  const list = [
    ['bogus', { modelType: 'bogus' }],
    ['proto', { modelType: '__proto__' }],
    ['constructor', { modelType: 'constructor' }],
    ['upper', { modelType: ' TTS ', typeConfig: { provider: 'openai' } }],
    ['empty', { modelType: '' }],
    ['embed-openai-ep', { modelType: 'embedding', endpoints: [{ type: 'openai' }] }],
    [
      'embed-two-ep',
      { modelType: 'embedding', endpoints: [{ type: 'embeddings' }, { type: 'openai' }] },
    ],
    ['chat-two-ep', { endpoints: [{ type: 'anthropic' }, { type: 'openai', method: 'get' }] }],
    ['cap-not-array', { capabilities: 'text' }],
    ['cap-unknown', { capabilities: ['text', 'telepathy', 5, ' vision '] }],
    ['cap-not-allowed', { modelType: 'embedding', capabilities: ['text', 'vision', 'tool_call'] }],
    ['cap-null', { capabilities: null }],
    ['limits-not-object', { limits: [1] }],
    ['limits-bad', { limits: JSON.parse('{"__proto__":1,"constructor":2,"a":-1,"b":1.5,"c":""}') }],
    ['limits-null', { limits: null }],
  ];
  return list.map(([name, extra]) => ({ id: `MT-${name}`, input: { ...base, ...extra } }));
}

const TYPE_CONFIG_LIST = [
  ['not-object', 'image', ['1024']],
  ['string', 'image', 'x'],
  ['null', 'image', null],
  ['int-bad', 'embedding', { dimensions: 1.5, maxInputTokens: 'abc' }],
  ['int-range', 'embedding', { dimensions: 0, maxInputTokens: 1000001 }],
  ['int-empty', 'rerank', { maxDocuments: '' }],
  ['bool-bad', 'asr', { diarization: 'yes', timestamps: 1 }],
  ['list-not-array', 'asr', { languages: 'zh', formats: 'mp3' }],
  ['stringlist-bad', 'image', { sizes: [1, 'x'.repeat(65), 'ok'] }],
  ['stringlist-many', 'moderation', { categories: Array.from({ length: 21 }, (_, i) => `c${i}`) }],
  ['enumlist-bad', 'asr', { formats: ['mp3', 'aiff', null] }],
  ['intlist-bad', 'video', { durations: [0, 61, 'x', 2.5, 3] }],
  ['intlist-many', 'video', { durations: Array.from({ length: 21 }, (_, i) => i + 1) }],
  ['unknown-key', 'image', { maxImages: 2, extra: 'x', __proto__: { maxImages: 9 } }],
  ['chat-any', 'chat', { anything: 1 }],
  ['tts-text-type', 'tts', { provider: 'openai', defaultVoice: 5 }],
  ['tts-text-long', 'tts', { provider: 'openai', defaultVoice: 'v'.repeat(129) }],
  ['tts-text-ctrl', 'tts', { provider: 'openai', defaultVoice: 'a\u0007b' }],
  ['tts-text-blank', 'tts', { provider: 'azure', apiVersion: '  ' }],
  ['tts-pattern', 'tts', { provider: 'volcengine-v3', resourceId: 'bad id', cluster: 'a/b' }],
  ['tts-apiversion', 'tts', { provider: 'azure', apiVersion: '2024 02' }],
  ['tts-select-bad', 'tts', { provider: 'acme', format: 'm4a', sampleRate: 11025 }],
  ['tts-no-provider', 'tts', { defaultVoice: 'alloy' }],
  ['tts-provider-proto', 'tts', { provider: '__proto__' }],
  ['tts-format-mismatch', 'tts', { provider: 'minimax', format: 'opus' }],
  ['tts-v3-defaults', 'tts', { provider: 'volcengine-v3' }],
  ['tts-auth-protocol', 'tts', { provider: 'volcengine-v3', authMode: 'LEGACY', protocol: 'sse' }],
];

function typeConfigCases() {
  const base = { baseUrl: BASE_URL, model: 'm', apiKey: FAKE_KEY };
  const cases = TYPE_CONFIG_LIST.map(([name, type, typeConfig]) => ({
    id: `TC-${name}`,
    input: { ...base, modelType: type, typeConfig },
  }));
  for (const legacyKey of ['voices', 'formats', 'sampleRates', 'strictVoices', 'speaker']) {
    cases.push({
      id: `TC-tts-legacy-${legacyKey}`,
      input: { ...base, modelType: 'tts', typeConfig: { provider: 'openai', [legacyKey]: [] } },
    });
  }
  cases.push({
    id: 'TC-tts-legacy-all',
    input: {
      ...base,
      modelType: 'tts',
      typeConfig: { voices: 1, formats: 1, sampleRates: 1, strictVoices: 1, speaker: 1 },
    },
  });
  return cases;
}

function typeConfigExtraCases() {
  const base = { baseUrl: BASE_URL, model: 'm', apiKey: FAKE_KEY };
  const cases = [];
  cases.push({
    id: 'TC-existing-fallback',
    input: { model: 'm2' },
    existing: existingFor('asr', { typeConfig: { languages: ['ja'], timestamps: true } }),
  });
  cases.push({
    id: 'TC-existing-invalid',
    input: {},
    existing: existingFor('image', { typeConfig: 'broken' }),
  });
  for (const provider of ['openai', 'azure', 'volcengine-v1', 'volcengine-v3', 'minimax', '']) {
    cases.push({
      id: `TC-tts-baseurl-${provider || 'none'}`,
      input: { model: 'm', apiKey: FAKE_KEY, modelType: 'tts', typeConfig: { provider } },
    });
  }
  cases.push({
    id: 'TC-tts-baseurl-explicit',
    input: { ...base, modelType: 'tts', typeConfig: { provider: 'openai' } },
  });
  return cases;
}

function endpointCases() {
  const base = { baseUrl: BASE_URL, model: 'm', apiKey: FAKE_KEY };
  const many = Array.from({ length: 17 }, (_, i) => ({
    type: `custom-${i}`,
    path: '/v1/messages',
  }));
  const list = [
    ['not-array', { endpoints: { type: 'openai' } }],
    ['empty', { endpoints: [] }],
    ['too-many', { endpoints: many }],
    [
      'bad-items',
      { endpoints: [null, [], 'x', { type: '' }, { type: 'a b' }, { type: 'volc-tts' }] },
    ],
    ['dup', { endpoints: [{ type: 'openai' }, { type: 'OpenAI' }] }],
    ['path-double-slash', { endpoints: [{ type: 'openai', path: '//evil' }] }],
    ['path-protocol', { endpoints: [{ type: 'openai', path: 'http://localhost/v1' }] }],
    ['path-space', { endpoints: [{ type: 'openai', path: '/v1/chat /completions' }] }],
    ['path-ctrl', { endpoints: [{ type: 'openai', path: '/v1/\u0001' }] }],
    ['path-query', { endpoints: [{ type: 'openai', path: '/v1/chat/completions?x=1' }] }],
    ['path-backslash', { endpoints: [{ type: 'openai', path: '/v1\\chat' }] }],
    ['path-dotdot', { endpoints: [{ type: 'openai', path: '/v1/../chat' }] }],
    ['path-long', { endpoints: [{ type: 'openai', path: `/${'p'.repeat(512)}` }] }],
    ['path-blank', { endpoints: [{ type: 'openai', path: '  ' }] }],
    ['path-relative', { endpoints: [{ type: 'anthropic', path: 'anthropic/v1/messages' }] }],
    ['method-bad', { endpoints: [{ type: 'openai', method: 'DELETE' }] }],
    ['custom-unknown', { endpoints: [{ type: 'my-gw', path: '/v9/do' }] }],
    ['custom-known', { endpoints: [{ type: 'my-gw', path: '/proxy/v1/chat/completions' }] }],
    ['legacy-openai', { protocol: 'openai' }],
    ['legacy-bad', { protocol: 'grpc' }],
  ];
  const cases = list.map(([name, extra]) => ({ id: `EP-${name}`, input: { ...base, ...extra } }));
  cases.push({
    id: 'EP-existing-endpoints',
    input: { model: 'm' },
    existing: existingFor('chat', {
      endpoints: [{ type: 'openai-response', path: '/v1/responses', method: 'POST' }],
    }),
  });
  return cases;
}

function baseUrlCases() {
  const base = { model: 'm', apiKey: FAKE_KEY };
  const urls = [
    ['empty', ''],
    ['long', `https://a.test/${'x'.repeat(2040)}`],
    ['ftp', 'ftp://files.example.test'],
    ['userinfo', 'https://user:pw@api.example.test'],
    ['no-scheme', 'api.example.test/v1/'],
    ['hash', 'https://api.example.test/v1///#frag'],
    ['query', 'https://api.example.test/?a=1'],
    ['bad-url', 'https://exa mple.test'],
    ['localhost', 'http://localhost:11434'],
    ['loopback', 'http://127.0.0.1:1234/v1'],
    ['ipv6', 'http://[::1]:8080'],
    ['private10', 'http://198.51.100.123'],
    ['private192', 'http://203.0.113.10'],
    ['public-ip', 'http://8.8.8.8'],
  ];
  const cases = urls.map(([name, baseUrl]) => ({ id: `BU-${name}`, input: { ...base, baseUrl } }));
  cases.push({
    id: 'BU-private-allowed',
    input: { ...base, baseUrl: 'http://192.0.2.1', allowPrivate: 1 },
  });
  cases.push({
    id: 'BU-private-inherit',
    input: { baseUrl: 'http://localhost' },
    existing: existingFor('chat'),
  });
  cases.push({
    id: 'BU-private-revoke',
    input: { baseUrl: 'http://localhost', allowPrivate: false },
    existing: existingFor('chat'),
  });
  return cases;
}

function miscFieldCases() {
  const base = { baseUrl: BASE_URL, apiKey: FAKE_KEY };
  const list = [
    ['model-empty', { model: '  ' }],
    ['model-long', { model: 'm'.repeat(201) }],
    ['model-200', { model: 'm'.repeat(200) }],
    ['thinking-bad', { model: 'm', thinkingPolicy: 'sometimes' }],
    ['thinking-always', { model: 'm', thinkingPolicy: ' always ' }],
    ['auth-bearer', { model: 'm', auth: 'bearer' }],
    ['auth-unknown', { model: 'm', auth: 'magic' }],
    ['input-null', null],
    ['input-string', 'oops'],
  ];
  return list.map(([name, extra]) => ({
    id: `F-${name}`,
    input: extra && typeof extra === 'object' ? { ...base, ...extra } : extra,
  }));
}

export const CASE_GROUPS_A = [
  modelTypeCases,
  modelTypeErrorCases,
  typeConfigCases,
  typeConfigExtraCases,
  endpointCases,
  baseUrlCases,
  miscFieldCases,
];

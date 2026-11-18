/*
 * normalizeAiModelConfig 特征测试用例矩阵（S4-4）第二部分：计费、数值拒绝、表达式、
 * 预算、上游密钥矩阵、keyStrategy、错误顺序、模型名控制字符。
 */
import {
  BASE_URL,
  FAKE_KEY,
  FAKE_KEY_LONG,
  FAKE_KEY_SPACED,
  existingFor,
} from './ai-config-normalize-cases.js';

const chat = { baseUrl: BASE_URL, model: 'm', apiKey: FAKE_KEY };
const typed = (modelType) => ({ ...chat, modelType });

const PRICING_LIST = [
  [
    'usage-nested',
    chat,
    {
      enabled: true,
      inputPrice: '2',
      outputPrice: '8',
      cacheWritePrice: '1',
      cacheReadPrice: '0.5',
      multiplier: '1.5',
    },
  ],
  [
    'usage-alias',
    chat,
    { configured: 'on', input: 3, output: 4, cacheWrite: 0, cacheRead: '', request: '0.1' },
  ],
  ['per-request', chat, { enabled: true, mode: 'per_request', requestPrice: '0.01' }],
  [
    'per-unit-tts',
    typed('tts'),
    { enabled: true, mode: 'per_unit', unit: 'characters', unitPrice: '1' },
  ],
  [
    'per-unit-image',
    typed('image'),
    {
      enabled: true,
      billingMode: 'per_unit',
      billingUnit: 'images',
      billingUnitPrice: '0.2',
      billingUnitSize: '2',
    },
  ],
  ['per-unit-switch-unit', typed('asr'), { mode: 'per_unit', unit: 'requests' }],
  ['per-unit-keep-size', typed('asr'), { mode: 'per_unit', unit: 'requests', unitSize: '5' }],
  ['per-unit-zero-price', typed('video'), { enabled: true, mode: 'per_unit', unitPrice: '' }],
  ['per-unit-disabled-zero', typed('video'), { enabled: false, mode: 'per_unit', unitPrice: '0' }],
  ['per-unit-bad-unit', typed('image'), { mode: 'per_unit', unit: 'tokens' }],
  ['per-unit-unknown-unit', typed('image'), { mode: 'per_unit', unit: 'parsecs' }],
  ['usage-bad-unit-silent', typed('image'), { mode: 'usage', unit: 'tokens' }],
  ['usage-unit-blank', typed('image'), { mode: 'usage', unit: '  ' }],
  ['chat-per-unit', chat, { mode: 'per_unit', unitPrice: '1' }],
  ['mode-bad', chat, { mode: 'bogus' }],
  ['mode-number', chat, { mode: 5 }],
  ['mode-trim', chat, { mode: ' per_request ' }],
  ['unitsize-zero', typed('tts'), { unitSize: '0' }],
  ['unitsize-frac', typed('tts'), { unitSize: '1.5' }],
  ['unitsize-max', typed('tts'), { unitSize: '1000000000' }],
  ['unitsize-over', typed('tts'), { unitSize: '1000000001' }],
  ['unitsize-text', typed('tts'), { unitSize: 'ten' }],
  ['unitsize-blank', typed('tts'), { unit: 'requests', unitSize: '' }],
  ['flags-off', chat, { enabled: 'off', inputPrice: '1' }],
  ['flags-zero', chat, { enabled: 0 }],
  ['flags-yes', chat, { enabled: 'yes' }],
  ['flags-false-text', chat, { configured: ' FALSE ' }],
  ['flat-keys', { ...chat, inputPrice: '5', mode: 'per_request', requestPrice: '2' }, undefined],
  ['flat-ignored-nested-wins', { ...chat, inputPrice: '5' }, { outputPrice: '6' }],
  ['pricing-not-object', { ...chat, pricing: 'cheap' }, undefined],
];

function pricingCases() {
  const cases = PRICING_LIST.map(([name, input, pricing]) => ({
    id: `P-${name}`,
    input: pricing === undefined ? input : { ...input, pricing },
  }));
  cases.push(
    {
      id: 'P-existing-keep',
      input: { pricing: { outputPrice: '9' } },
      existing: existingFor('chat'),
    },
    {
      id: 'P-existing-blank',
      input: { pricing: { inputPrice: '', multiplier: '  ', requestPrice: null } },
      existing: existingFor('chat'),
    },
    {
      id: 'P-existing-garbage',
      input: { model: 'm' },
      existing: existingFor('chat', {
        pricing: {
          mode: 'per_unit',
          input: 'NaN',
          output: -3,
          multiplier: 'x',
          unitSize: 1.5,
          unit: 'images',
          expression: 7,
          request: Infinity,
        },
      }),
    },
    {
      id: 'P-existing-multiplier-missing',
      input: {},
      existing: existingFor('image', { pricing: { mode: 'weird', unit: 'images', unitSize: '4' } }),
    },
    {
      id: 'P-validate-false',
      input: { pricing: { mode: 'bogus', inputPrice: '-1', expression: 'input *' } },
      existing: existingFor('chat'),
      opts: { validatePricing: false },
    },
    {
      id: 'P-validate-false-new',
      input: { ...chat, pricing: { inputPrice: '-1' } },
      opts: { validatePricing: false },
    },
  );
  return cases;
}

const NUMBER_VALUES = [
  ['sci', '1e3'],
  ['sci-upper', '1E3'],
  ['neg', '-1'],
  ['neg-zero', '-0'],
  ['nan', 'NaN'],
  ['inf', 'Infinity'],
  ['fullwidth', '１'],
  ['comma', '1,000'],
  ['plus', '+1'],
  ['two-dots', '1.2.3'],
  ['num-1e21', 1e21],
  ['num-tiny', 0.0000001],
  ['trailing-garbage', ' 12abc'],
  ['leading-dot', '.5'],
  ['trailing-dot', '5.'],
  ['array', ['1']],
  ['blank', ''],
  ['spaces', '   '],
  ['null', null],
  ['bool', true],
  ['max', '1000000'],
  ['max-plus', '1000000.000001'],
  ['dec-6', '0.000001'],
  ['dec-7', '0.0000001'],
  ['dec-trailing-zero', '2.5000000'],
];

const MULTIPLIER_VALUES = [
  ['max', '100'],
  ['over', '100.0001'],
  ['dec-4', '0.0001'],
  ['dec-5', '0.00001'],
  ['blank', ''],
  ['neg', '-2'],
  ['sci', '2e1'],
];

function numberCases() {
  const cases = [];
  for (const [name, value] of NUMBER_VALUES) {
    cases.push({ id: `N-input-${name}`, input: { ...chat, pricing: { inputPrice: value } } });
  }
  for (const [name, value] of NUMBER_VALUES.slice(0, 12)) {
    cases.push({
      id: `N-unitprice-${name}`,
      input: { ...typed('tts'), pricing: { mode: 'per_unit', unitPrice: value } },
    });
  }
  for (const [name, value] of MULTIPLIER_VALUES) {
    cases.push({ id: `N-multiplier-${name}`, input: { ...chat, pricing: { multiplier: value } } });
  }
  cases.push({
    id: 'N-all-fields-bad',
    input: {
      ...typed('tts'),
      pricing: {
        inputPrice: '-1',
        outputPrice: 'NaN',
        cacheWritePrice: '1e2',
        cacheReadPrice: '１',
        requestPrice: '1,0',
        unitPrice: '-3',
        multiplier: '101',
      },
    },
  });
  return cases;
}

function expressionCases() {
  const list = [
    ['valid', { expression: ' p * 2 ' }],
    ['valid-mode', { enabled: true, mode: 'expression', billingExpression: 'p * 2' }],
    ['syntax', { expression: 'input *' }],
    ['syntax-mid', { expression: 'p * (2 + ' }],
    ['too-long', { expression: '1+'.repeat(1000) + '1' }],
    ['null', { expression: null }],
    ['number', { expression: 42 }],
    ['blank', { expression: '   ' }],
    ['mode-empty', { enabled: true, mode: 'expression', expression: '' }],
    ['mode-empty-disabled', { enabled: false, mode: 'expression' }],
    ['unknown-var', { expression: 'foo * 2' }],
  ];
  const cases = list.map(([name, pricing]) => ({ id: `E-${name}`, input: { ...chat, pricing } }));
  cases.push({
    id: 'E-existing-null-clears',
    input: { pricing: { expression: null } },
    existing: existingFor('chat', {
      pricing: { mode: 'expression', expression: 'p', configured: true },
    }),
  });
  return cases;
}

function budgetCases() {
  const list = [
    ['keep', undefined],
    ['null', null],
    ['empty-string', ''],
    ['string', 'daily'],
    ['array', []],
    [
      'valid',
      {
        enabled: true,
        dailyTokens: 1000,
        monthlyCost: '12.5',
        softPercent: 80,
        hardAction: 'warn',
      },
    ],
    [
      'invalid',
      { dailyTokens: -1, monthlyTokens: 1.5, dailyCost: 'x', softPercent: 10, hardAction: 'stop' },
    ],
    ['empty-object', {}],
  ];
  return list.map(([name, budget]) => ({
    id: `G-${name}`,
    input: budget === undefined ? { model: 'm' } : { model: 'm', budget },
    existing: existingFor('chat'),
  }));
}

const KEY_VALUES = [
  ['absent', undefined],
  ['empty', ''],
  ['blank', '   '],
  ['valid', FAKE_KEY],
  ['spaced', FAKE_KEY_SPACED],
  ['long', FAKE_KEY_LONG],
];
const KEY_EXISTING = [
  ['none', null],
  ['has', { hasKey: true }],
  ['nokey', { hasKey: false }],
];

function keyMatrixCases() {
  const cases = [];
  for (const auth of ['auto', 'none']) {
    for (const [keyName, apiKey] of KEY_VALUES) {
      for (const clearKey of [false, true]) {
        for (const [existingName, existingKey] of KEY_EXISTING) {
          for (const requireKey of [true, false]) {
            const input = { baseUrl: BASE_URL, model: 'm', auth };
            if (apiKey !== undefined) input.apiKey = apiKey;
            if (clearKey) input.clearKey = true;
            cases.push({
              id: `K-${auth}-${keyName}-${clearKey ? 'clear' : 'keep'}-${existingName}-${requireKey ? 'req' : 'opt'}`,
              input,
              existing: existingKey && { ...existingKey, auth },
              opts: { requireKey },
            });
          }
        }
      }
    }
  }
  return cases;
}

function keyStrategyCases() {
  const list = [
    ['absent', undefined, undefined],
    ['inherit-first', undefined, 'first'],
    ['inherit-other', undefined, 'weird'],
    ['null', null, 'first'],
    ['empty', '', 'first'],
    ['trim-first', ' first ', 'rotate'],
    ['rotate', 'rotate', 'first'],
    ['bogus', 'random', 'first'],
    ['number', 5, undefined],
  ];
  return list.map(([name, keyStrategy, existingStrategy]) => {
    const input = { ...chat };
    if (keyStrategy !== undefined) input.keyStrategy = keyStrategy;
    return {
      id: `KS-${name}`,
      input,
      existing:
        existingStrategy === undefined ? null : { hasKey: true, keyStrategy: existingStrategy },
    };
  });
}

function orderCases() {
  return [
    {
      id: 'O-everything',
      input: {
        modelType: 'bogus',
        endpoints: [{ type: 'openai', path: '//x' }],
        baseUrl: 'ftp://x',
        model: '',
        thinkingPolicy: 'x',
        capabilities: ['nope'],
        typeConfig: [],
        limits: { a: -1 },
        pricing: { mode: 'per_unit', inputPrice: '-1', unitPrice: 'x', expression: 'input *' },
        budget: { dailyTokens: -5 },
        keyStrategy: 'x',
        apiKey: FAKE_KEY_SPACED,
        clearKey: true,
      },
    },
    {
      id: 'O-type-before-budget',
      input: {
        modelType: 'tts',
        baseUrl: BASE_URL,
        model: 'm',
        typeConfig: { voices: [] },
        pricing: { unitSize: '0', multiplier: '-1' },
        budget: 'x',
      },
    },
    {
      id: 'O-endpoints-vs-type',
      input: {
        modelType: 'image',
        endpoints: [{ type: 'openai' }, { type: 'image-generation', method: 'PUT' }],
        model: 'm\u0000',
        capabilities: ['vision'],
        keyStrategy: 'x',
      },
      opts: { requireKey: true },
    },
  ];
}

export const CONTROL_CODES = [
  ...Array.from({ length: 0x20 }, (_, code) => code),
  0x7f,
  0x20,
  0x7e,
  0x80,
  0xa0,
  0x2028,
];

function controlCharCases() {
  return CONTROL_CODES.map((code) => ({
    id: `C-${code.toString(16).padStart(4, '0')}`,
    input: { ...chat, model: `m${String.fromCharCode(code)}x` },
  }));
}

export const CASE_GROUPS_B = [
  pricingCases,
  numberCases,
  expressionCases,
  budgetCases,
  keyMatrixCases,
  keyStrategyCases,
  orderCases,
  controlCharCases,
];

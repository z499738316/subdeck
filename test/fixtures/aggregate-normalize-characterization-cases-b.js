/*
 * normalizeAggregateInput 用例矩阵（S4-3 特征测试）第二部分：
 * A ai / B book_source / P profile / K 访问密钥矩阵。
 * BOOK_EMPTY_CASES 必须在插入书源合集之前执行。
 */
import { RID, TOKENS, ex } from './aggregate-normalize-characterization.js';

const ai = (id, extra = {}) => ({
  name: `s43c-${id}`,
  slug: `s43c-${id}`,
  kind: 'ai',
  accessToken: TOKENS.ai,
  modelIds: [RID.aiKey],
  ...extra,
});
const aiExisting = (config = {}, extra = {}) =>
  ex('ai', {
    config: {
      scene: 'chat',
      modelIds: [RID.aiKey, RID.aiNone],
      strategy: 'first',
      failover: false,
      modelWeights: { [RID.aiKey]: 30, [RID.aiNone]: 40 },
      budget: { enabled: true, dailyTokens: 1000 },
      ...config,
    },
    collection: 'oldc',
    ruleIds: [1],
    rulePolicies: { a: 'b' },
    options: { mixedPort: 1 },
    ...extra,
  });

export const AI_CASES = [
  { id: 'A1-minimal', input: ai('a1a') },
  { id: 'A1-config-string', input: ai('a1b', { config: 'x' }) },
  { id: 'A1-config-array', input: ai('a1c', { config: [] }) },
  { id: 'A1-config-null', input: ai('a1d', { config: null }) },
  { id: 'A1-modelids-not-array', input: ai('a1e', { modelIds: 'x' }) },
  { id: 'A1-modelids-empty', input: ai('a1f', { modelIds: [] }) },
  { id: 'A1-modelids-missing', input: ai('a1g', { modelIds: undefined }) },
  {
    id: 'A1-modelids-top-over-config',
    input: ai('a1h', { modelIds: [RID.aiNone], config: { modelIds: [RID.aiKey] } }),
  },
  {
    id: 'A1-modelids-config',
    input: ai('a1i', { modelIds: undefined, config: { modelIds: [9] } }),
  },
  {
    id: 'A1-modelids-filter',
    input: ai('a1j', { modelIds: [0, -1, 'x', 1.5, RID.aiKey, RID.aiKey, String(RID.aiKey)] }),
  },
  {
    id: 'A1-model-warnings',
    input: ai('a1k', {
      modelIds: [999, RID.ruleOn, RID.aiOff, RID.aiNoKey, RID.aiNone, RID.aiKey],
    }),
  },
  { id: 'A1-none-valid', input: ai('a1l', { modelIds: [999, RID.ruleOn] }) },
  { id: 'A2-scene-tts', input: ai('a2a', { config: { scene: ' TTS ' }, modelIds: [RID.aiTts] }) },
  { id: 'A2-scene-bogus', input: ai('a2b', { config: { scene: 'bogus' } }) },
  { id: 'A2-scene-empty', input: ai('a2c', { config: { scene: '' } }) },
  { id: 'A2-scene-null', input: ai('a2d', { config: { scene: null } }) },
  {
    id: 'A2-scene-top-over-config',
    input: ai('a2e', { scene: 'speech', config: { scene: 'chat' }, modelIds: [11, 12] }),
  },
  {
    id: 'A2-scene-mismatch',
    input: ai('a2f', { scene: 'chat', modelIds: [RID.aiTts, RID.aiKey, RID.aiImage, RID.aiOff] }),
  },
  {
    id: 'A2-scene-mismatch-embedding',
    input: ai('a2g', { scene: 'embedding', modelIds: [RID.aiEmbed, RID.aiKey] }),
  },
  { id: 'A2-scene-image', input: ai('a2h', { scene: 'IMAGE', modelIds: [RID.aiImage] }) },
  {
    id: 'A2-scene-bogus-and-mismatch',
    input: ai('a2i', { scene: 'bogus', modelIds: [RID.aiTts, 999] }),
  },
  { id: 'A3-strategy-first', input: ai('a3a', { config: { strategy: 'first' } }) },
  { id: 'A3-strategy-weighted', input: ai('a3b', { config: { strategy: 'weighted' } }) },
  { id: 'A3-strategy-normal', input: ai('a3c', { config: { strategy: 'normal' } }) },
  { id: 'A3-strategy-random', input: ai('a3d', { config: { strategy: 'random' } }) },
  { id: 'A3-strategy-round-robin', input: ai('a3e', { config: { strategy: 'round_robin' } }) },
  { id: 'A3-strategy-bogus', input: ai('a3f', { config: { strategy: 'x' } }) },
  { id: 'A3-strategy-null', input: ai('a3g', { config: { strategy: null } }) },
  { id: 'A4-failover-false', input: ai('a4a', { config: { failover: false } }) },
  { id: 'A4-failover-zero', input: ai('a4b', { config: { failover: 0 } }) },
  { id: 'A4-failover-string', input: ai('a4c', { config: { failover: 'no' } }) },
  {
    id: 'A5-weights-valid',
    input: ai('a5a', {
      modelIds: [RID.aiKey, RID.aiNone, RID.aiNoKey],
      config: {
        modelWeights: { [RID.aiKey]: '20', [RID.aiNone]: ' ', [RID.aiNoKey]: null, 99: 5 },
      },
    }),
  },
  {
    id: 'A5-weights-invalid',
    input: ai('a5b', {
      modelIds: [RID.aiKey, RID.aiNone, RID.aiNoKey, RID.aiOff, RID.aiTts, RID.aiAsr],
      config: {
        strategy: 'random',
        modelWeights: {
          [RID.aiKey]: 0,
          [RID.aiNone]: 101,
          [RID.aiNoKey]: 1.5,
          [RID.aiOff]: true,
          [RID.aiTts]: {},
          [RID.aiAsr]: 'abc',
        },
      },
    }),
  },
  {
    id: 'A5-weights-missing-model-name',
    input: ai('a5c', {
      modelIds: [999, RID.aiKey],
      config: { modelWeights: { 999: 0, [RID.aiKey]: 0 } },
    }),
  },
  { id: 'A5-weights-array', input: ai('a5d', { config: { modelWeights: [1] } }) },
  { id: 'A5-weights-string', input: ai('a5e', { config: { modelWeights: 'x' } }) },
  {
    id: 'A5-weights-normal-silent',
    input: ai('a5f', { config: { strategy: 'normal', modelWeights: { [RID.aiKey]: 0 } } }),
  },
  {
    id: 'A5-weights-normal-format-silent',
    input: ai('a5g', { config: { strategy: 'normal', modelWeights: 'x' } }),
  },
  {
    id: 'A6-budget-valid',
    input: ai('a6a', { config: { budget: { enabled: true, dailyTokens: 5000 } } }),
  },
  { id: 'A6-budget-null', input: ai('a6b', { config: { budget: null } }) },
  { id: 'A6-budget-empty-string', input: ai('a6c', { config: { budget: '' } }) },
  { id: 'A6-budget-empty-object', input: ai('a6d', { config: { budget: {} } }) },
  { id: 'A6-budget-array', input: ai('a6e', { config: { budget: [] } }) },
  { id: 'A6-budget-string', input: ai('a6f', { config: { budget: 'x' } }) },
  {
    id: 'A6-budget-invalid',
    input: ai('a6g', {
      scene: 'bogus',
      config: { strategy: 'x', budget: { dailyTokens: -1, softPercent: 999 } },
    }),
  },
  { id: 'A6-update-keep-budget', input: { config: { strategy: 'first' } }, existing: aiExisting() },
  { id: 'A6-update-clear-budget', input: { config: { budget: {} } }, existing: aiExisting() },
  { id: 'A6-update-no-budget', input: {}, existing: aiExisting({ budget: undefined }) },
  {
    id: 'A7-update-partial-config',
    input: { config: { modelIds: [RID.aiKey] } },
    existing: aiExisting(),
  },
  { id: 'A7-update-no-config', input: {}, existing: aiExisting() },
  { id: 'A7-update-top-modelids', input: { modelIds: [RID.aiNone] }, existing: aiExisting() },
  {
    id: 'A7-update-scene-from-existing',
    input: { config: { modelIds: [RID.aiTts] } },
    existing: aiExisting({ scene: 'speech' }),
  },
  {
    id: 'A7-update-existing-legacy-strategy',
    input: {},
    existing: aiExisting({ strategy: 'round_robin' }),
  },
  {
    id: 'A7-existing-other-kind',
    input: { modelIds: [RID.aiKey] },
    existing: ex('substore', {
      config: { modelIds: [9], scene: 'tts', budget: { enabled: true } },
    }),
  },
  {
    id: 'A8-extra-config-keys',
    input: ai('a8a', {
      config: { apiKey: 'k', accessToken: 't', baseUrl: 'u', strategy: 'first' },
    }),
  },
  { id: 'A8-token-five', input: ai('a8b', { accessToken: TOKENS.five }) },
];

const book = (id, extra = {}) => ({
  name: `s43c-${id}`,
  slug: `s43c-${id}`,
  kind: 'book_source',
  ...extra,
});
const bookExisting = (config = {}, extra = {}) =>
  ex('book_source', {
    config: { mode: 'selected', resourceIds: [RID.bookOn], healthFilter: 'reachable', ...config },
    collection: 'oldc',
    ruleIds: [1],
    options: { mixedPort: 1 },
    ...extra,
  });

export const BOOK_EMPTY_CASES = [
  { id: 'B0-all-no-sources', input: book('b0a', { mode: 'all' }) },
  {
    id: 'B0-config-all-no-sources',
    input: book('b0b', { config: { mode: 'all', healthFilter: 'x' } }),
  },
];

export const BOOK_CASES = [
  { id: 'B1-mode-all', input: book('b1a', { mode: 'all' }) },
  { id: 'B1-mode-selected', input: book('b1b', { mode: 'selected', resourceIds: [RID.bookOn] }) },
  { id: 'B1-mode-bogus', input: book('b1c', { mode: 'x', resourceIds: [RID.bookOn] }) },
  { id: 'B1-mode-null', input: book('b1d', { mode: null, resourceIds: [RID.bookOn] }) },
  {
    id: 'B1-mode-top-over-config',
    input: book('b1e', { mode: 'selected', config: { mode: 'all', resourceIds: [RID.bookOn] } }),
  },
  { id: 'B1-config-string', input: book('b1f', { config: 'x', resourceIds: [RID.bookOn] }) },
  { id: 'B1-config-array', input: book('b1g', { config: [], resourceIds: [RID.bookOn] }) },
  { id: 'B2-ids-not-array', input: book('b2a', { resourceIds: 'x' }) },
  { id: 'B2-ids-missing', input: book('b2b') },
  {
    id: 'B2-ids-filter',
    input: book('b2c', {
      resourceIds: [0, -1, 'x', 1.5, RID.bookOn, RID.bookOn, String(RID.bookOn)],
    }),
  },
  {
    id: 'B2-ids-warnings',
    input: book('b2d', { resourceIds: [999, RID.ruleOn, RID.bookOff, RID.bookOn] }),
  },
  { id: 'B2-ids-none-valid', input: book('b2e', { resourceIds: [999, RID.tvOn] }) },
  { id: 'B2-ids-config', input: book('b2f', { config: { resourceIds: [RID.bookOff] } }) },
  { id: 'B3-health-reachable', input: book('b3a', { mode: 'all', healthFilter: 'reachable' }) },
  { id: 'B3-health-all', input: book('b3b', { mode: 'all', config: { healthFilter: 'all' } }) },
  { id: 'B3-health-bogus', input: book('b3c', { mode: 'all', healthFilter: 'x' }) },
  { id: 'B3-health-null', input: book('b3d', { mode: 'all', healthFilter: null }) },
  { id: 'B4-update-fallback', input: {}, existing: bookExisting() },
  { id: 'B4-update-mode-all', input: { mode: 'all' }, existing: bookExisting() },
  {
    id: 'B4-update-override',
    input: { config: { resourceIds: [RID.bookOff], healthFilter: 'all' } },
    existing: bookExisting(),
  },
  {
    id: 'B4-existing-other-kind',
    input: {},
    existing: ex('ai', { kind: 'book_source', config: { mode: 'all' } }),
  },
  {
    id: 'B4-existing-kind-mismatch',
    input: {},
    existing: { ...bookExisting(), kind: 'book_source', config: { resourceIds: [RID.bookOn] } },
  },
  {
    id: 'B5-extra-config-keys',
    input: book('b5a', { config: { mode: 'all', apiKey: 'k', accessToken: 't' } }),
  },
];

const PROFILE_OK = {
  subscriptions: [{ name: 's43c-订阅' }],
  rules: [{ type: 'resource', id: RID.ruleOn }],
  groups: [
    { name: 'PROXY', type: 'select', members: [{ type: 'subscription', name: 's43c-订阅' }] },
  ],
  final: 'PROXY',
};
const PROFILE_BAD = {
  subscriptions: [{ name: 'a/b' }],
  rules: [{ type: 'resource', id: 999 }],
  groups: [{ name: '', type: 'bogus', members: ['NOPE'] }],
  final: 'NOPE',
};
const profile = (id, extra = {}) => ({
  name: `s43c-${id}`,
  slug: `s43c-${id}`,
  kind: 'profile',
  ...extra,
});
const profileExisting = (extra = {}) =>
  ex('profile', {
    config: { ...PROFILE_OK, settings: { 'mixed-port': 7999 } },
    collection: 'oldc',
    ruleIds: [1],
    options: { mixedPort: 1 },
    ...extra,
  });

export const PROFILE_CASES = [
  { id: 'P0-default', input: profile('p0a') },
  { id: 'P0-valid', input: profile('p0b', { config: PROFILE_OK }) },
  { id: 'P0-invalid', input: profile('p0c', { config: PROFILE_BAD, name: '' }) },
  { id: 'P1-config-string', input: profile('p1a', { config: 'x' }) },
  { id: 'P1-config-array', input: profile('p1b', { config: [] }) },
  { id: 'P1-config-null', input: profile('p1c', { config: null }) },
  { id: 'P1-update-config-string', input: { config: 'x' }, existing: profileExisting() },
  {
    id: 'P2-update-previous',
    input: { config: { groups: PROFILE_OK.groups } },
    existing: profileExisting(),
  },
  { id: 'P2-update-no-config', input: {}, existing: profileExisting() },
  {
    id: 'P2-existing-other-kind',
    input: { config: { final: 'DIRECT' } },
    existing: ex('substore', { kind: 'profile', config: null }),
  },
  { id: 'P3-token-explicit', input: profile('p3a', { accessToken: TOKENS.explicit }) },
  { id: 'P3-token-five', input: profile('p3b', { accessToken: TOKENS.five }) },
];

const KIND_INPUT = {
  substore: { subscriptions: ['s43c-订阅'] },
  rules: { ruleIds: [RID.ruleOn] },
  tvbox: { config: { customResourceIds: [RID.tvOn] } },
  ai: { modelIds: [RID.aiKey] },
  book_source: { mode: 'all' },
  profile: {},
};
const TOKEN_INPUTS = [
  ['absent', undefined],
  ['null', null],
  ['empty', ''],
  ['blank', '  '],
  ['explicit', TOKENS.explicit],
];
const EXISTING_STATES = [
  ['new', null],
  ['has-token', TOKENS.old],
  ['no-token', ''],
];

function keyCase(kind, [tokenLabel, token], [stateLabel, existingToken]) {
  const input = { ...KIND_INPUT[kind] };
  if (tokenLabel !== 'absent') input.accessToken = token;
  if (stateLabel === 'new') Object.assign(input, { name: `s43c-k-${kind}`, slug: 's43c-k', kind });
  const existing = stateLabel === 'new' ? null : ex(kind, { accessToken: existingToken });
  if (existing && kind === 'book_source') existing.config = { mode: 'all' };
  const id = `K-${kind}-${tokenLabel}-${stateLabel}`;
  return existing ? { id, input, existing } : { id, input };
}

export const KEY_CASES = Object.keys(KIND_INPUT).flatMap((kind) =>
  TOKEN_INPUTS.flatMap((token) => EXISTING_STATES.map((state) => keyCase(kind, token, state))),
);

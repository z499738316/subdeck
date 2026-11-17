/*
 * normalizeAggregateInput 用例矩阵（S4-3 特征测试）第一部分：
 * C 公共 / S substore / R rules / T tvbox。每个用例 { id, input, existing? , noArgs? }。
 */
import { RID, TOKENS, ex } from './aggregate-normalize-characterization.js';

const SUB = { subscriptions: ['s43c-订阅'] };
const sub = (id, extra = {}) => ({ name: `s43c-${id}`, slug: `s43c-${id}`, ...SUB, ...extra });

export const COMMON_CASES = [
  { id: 'C0-no-args', noArgs: true },
  { id: 'C0-empty-input', input: {} },
  { id: 'C1-name-empty', input: sub('c1a', { name: '' }) },
  { id: 'C1-name-space', input: sub('c1b', { name: '   ' }) },
  { id: 'C1-name-80', input: sub('c1c', { name: 'x'.repeat(80) }) },
  { id: 'C1-name-81', input: sub('c1d', { name: 'x'.repeat(81) }) },
  { id: 'C1-name-trim', input: sub('c1e', { name: '  s43c-两端空白  ' }) },
  { id: 'C1-name-emoji-80', input: sub('c1f', { name: '\u{1F600}'.repeat(40) }) },
  { id: 'C1-name-emoji-82', input: sub('c1g', { name: '\u{1F600}'.repeat(41) }) },
  { id: 'C1-name-number', input: sub('c1h', { name: 12345 }) },
  { id: 'C1-name-existing', input: { ...SUB }, existing: ex('substore') },
  { id: 'C1-name-null-existing', input: { name: null, ...SUB }, existing: ex('substore') },
  { id: 'C2-kind-default', input: { name: 's43c-c2', slug: 's43c-c2', ...SUB } },
  { id: 'C2-kind-default-random-slug', input: { name: 's43c-c2r', ...SUB } },
  { id: 'C2-kind-bogus', input: { name: 's43c-c2b', kind: 'bogus' } },
  { id: 'C2-kind-bogus-slug', input: { name: 's43c-c2c', kind: 'bogus', slug: 's43c-c2c' } },
  { id: 'C2-kind-null', input: { name: 's43c-c2d', kind: null, slug: 's43c-c2d', ...SUB } },
  { id: 'C2-update-kind-ai', input: { kind: 'ai', ...SUB }, existing: ex('substore') },
  { id: 'C2-update-kind-profile', input: { kind: 'profile' }, existing: ex('rules') },
  {
    id: 'C2-existing-unknown',
    input: { name: 's43c-未知', config: { a: 1 }, ruleIds: [RID.ruleOn] },
    existing: ex('legacyx', {
      collection: 'oldc',
      config: { keep: true },
      ruleIds: [7, 8],
      rulePolicies: { a: 'DIRECT' },
      options: { mixedPort: 1234 },
    }),
  },
  { id: 'C2-existing-unknown-no-options', input: {}, existing: ex('legacyx', { options: null }) },
  { id: 'C3-slug-invalid', input: sub('c3a', { slug: 'Bad_Slug' }) },
  { id: 'C3-slug-reserved', input: sub('c3b', { slug: 'api' }) },
  { id: 'C3-slug-56', input: sub('c3c', { slug: 'a'.repeat(56) }) },
  { id: 'C3-slug-57', input: sub('c3d', { slug: 'a'.repeat(57) }) },
  { id: 'C3-slug-null', input: sub('c3e', { slug: null }) },
  { id: 'C3-slug-blank', input: sub('c3f', { slug: '   ' }) },
  { id: 'C3-slug-trim', input: sub('c3g', { slug: '  s43c-c3g  ' }) },
  { id: 'C3-update-keep', input: { ...SUB }, existing: ex('substore') },
  { id: 'C3-update-change', input: { slug: 's43c-new', ...SUB }, existing: ex('substore') },
  { id: 'C3-update-blank', input: { slug: '', ...SUB }, existing: ex('substore') },
  { id: 'C3-update-invalid', input: { slug: 'X Y', ...SUB }, existing: ex('substore') },
  { id: 'C3-update-no-existing-slug', input: { ...SUB }, existing: ex('substore', { slug: '' }) },
  { id: 'C3-rules-random-prefix', input: { name: 's43c-c3r', kind: 'rules', ruleIds: [1] } },
  {
    id: 'C3-rules-legado-random-prefix',
    input: { name: 's43c-c3l', kind: 'rules', config: { ruleType: 'replace' }, ruleIds: [4] },
  },
  { id: 'C3-tvbox-random-prefix', input: { name: 's43c-c3t', kind: 'tvbox', config: {} } },
  { id: 'C4-token-5', input: sub('c4a', { accessToken: TOKENS.five }) },
  { id: 'C4-token-6', input: sub('c4b', { accessToken: TOKENS.explicit }) },
  { id: 'C4-token-trim', input: sub('c4c', { accessToken: ' abcdef ' }) },
  { id: 'C4-token-number', input: sub('c4d', { accessToken: 1234567 }) },
  {
    id: 'C4-existing-token-short',
    input: { ...SUB },
    existing: ex('substore', { accessToken: 'ab' }),
  },
  { id: 'C5-new-default', input: sub('c5a') },
  { id: 'C5-new-explicit-false', input: sub('c5b', { enabled: 0, hidden: 'x' }) },
  { id: 'C5-new-explicit-true', input: sub('c5c', { enabled: 'yes', hidden: 0 }) },
  { id: 'C5-new-null', input: sub('c5d', { enabled: null, hidden: null }) },
  { id: 'C5-update-default', input: { ...SUB }, existing: ex('substore') },
  {
    id: 'C5-update-explicit',
    input: { enabled: 1, hidden: false, ...SUB },
    existing: ex('substore'),
  },
  {
    id: 'C5-update-existing-hidden-missing',
    input: { ...SUB },
    existing: ex('substore', { hidden: undefined, enabled: true }),
  },
  {
    id: 'C6-error-order',
    input: { subscriptions: 'x', name: '', slug: 'BAD', kind: 'bogus', accessToken: 'abc' },
  },
  {
    id: 'C6-error-order-substore',
    input: { subscriptions: ['a/b'], name: 'x'.repeat(81), slug: 'api', accessToken: 'abc' },
  },
  {
    id: 'C7-rules-bad-subscriptions',
    input: { name: 's43c-c7a', slug: 's43c-c7a', kind: 'rules', subscriptions: 'x', ruleIds: [1] },
  },
  {
    id: 'C7-ai-bad-subscriptions',
    input: {
      name: 's43c-c7b',
      slug: 's43c-c7b',
      kind: 'ai',
      subscriptions: ['a/b'],
      modelIds: [7],
    },
  },
  {
    id: 'C7-tvbox-bad-subscriptions',
    input: { name: 's43c-c7c', slug: 's43c-c7c', kind: 'tvbox', subscriptions: 'x', config: {} },
  },
  {
    id: 'C7-profile-existing-object-subscriptions',
    input: {},
    existing: ex('profile', {
      config: { subscriptions: [{ name: 's43c-订阅' }], rules: [], groups: [], final: 'DIRECT' },
    }),
  },
];

const many = (count, prefix) => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

export const SUBSTORE_CASES = [
  { id: 'S1-missing', input: { name: 's43c-s1a', slug: 's43c-s1a' } },
  { id: 'S1-empty', input: sub('s1b', { subscriptions: [] }) },
  { id: 'S1-not-array', input: sub('s1c', { subscriptions: 'abc' }) },
  { id: 'S1-null', input: sub('s1d', { subscriptions: null }) },
  { id: 'S1-slash', input: sub('s1e', { subscriptions: ['a/b', 'ok'] }) },
  { id: 'S1-128', input: sub('s1f', { subscriptions: ['x'.repeat(128)] }) },
  { id: 'S1-129', input: sub('s1g', { subscriptions: ['x'.repeat(129), 'ok'] }) },
  { id: 'S1-dedupe', input: sub('s1h', { subscriptions: [' a ', 'a', '', null, 'b', 3] }) },
  { id: 'S1-all-blank', input: sub('s1i', { subscriptions: ['', '  ', null] }) },
  { id: 'S1-100', input: sub('s1j', { subscriptions: many(100, 'n') }) },
  { id: 'S1-101', input: sub('s1k', { subscriptions: many(101, 'n') }) },
  { id: 'S1-101-dup', input: sub('s1l', { subscriptions: [...many(100, 'n'), 'n0'] }) },
  {
    id: 'S1-existing-subscriptions',
    input: {},
    existing: ex('substore', { config: { subscriptions: ['old-a', 'old-b'] } }),
  },
  { id: 'S2-collection', input: { name: 's43c-s2a', slug: 's43c-s2a', collection: ' c1 ' } },
  {
    id: 'S2-collection-200',
    input: { name: 's43c-s2b', slug: 's43c-s2b', collection: 'c'.repeat(200) },
  },
  {
    id: 'S2-collection-201',
    input: { name: 's43c-s2c', slug: 's43c-s2c', collection: 'c'.repeat(201) },
  },
  { id: 'S2-both', input: sub('s2d', { collection: 'c' }) },
  { id: 'S2-existing-collection', input: {}, existing: ex('substore', { collection: 'oldc' }) },
  {
    id: 'S2-existing-collection-override',
    input: { collection: 'newc' },
    existing: ex('substore', { collection: 'oldc' }),
  },
  { id: 'S3-port-string', input: sub('s3a', { options: { mixedPort: '7891' } }) },
  { id: 'S3-port-0', input: sub('s3b', { options: { mixedPort: 0 } }) },
  { id: 'S3-port-65535', input: sub('s3c', { options: { mixedPort: 65535 } }) },
  { id: 'S3-port-65536', input: sub('s3d', { options: { mixedPort: 65536 } }) },
  { id: 'S3-port-float', input: sub('s3e', { options: { mixedPort: 1.5 } }) },
  { id: 'S3-port-abc', input: sub('s3f', { options: { mixedPort: 'abc' } }) },
  { id: 'S3-port-null', input: sub('s3g', { options: { mixedPort: null } }) },
  { id: 'S3-options-missing', input: sub('s3h') },
  {
    id: 'S3-options-explicit',
    input: sub('s3i', { options: { allowLan: 1, ipv6: 0, dns: 'system', extra: 'x' } }),
  },
  { id: 'S3-dns-bogus', input: sub('s3j', { options: { dns: 'x', allowLan: null } }) },
  { id: 'S3-options-array', input: sub('s3k', { options: [1, 2] }) },
  { id: 'S3-options-string', input: sub('s3l', { options: 'x' }) },
  {
    id: 'S3-update-existing-options',
    input: { ...SUB },
    existing: ex('substore', {
      options: { mixedPort: 1234, allowLan: true, dns: 'system' },
      rulePolicies: { a: 'DIRECT' },
      ruleIds: [1, 2],
    }),
  },
  {
    id: 'S3-update-override-options',
    input: { ...SUB, options: { mixedPort: 99999 } },
    existing: ex('substore', { options: { mixedPort: 1234, allowLan: true } }),
  },
  {
    id: 'S4-link-shape',
    input: {
      name: 's43c-订阅 · 订阅链接',
      kind: 'substore',
      subscriptions: ['s43c-订阅'],
      accessToken: TOKENS.link,
      enabled: true,
      hidden: true,
    },
  },
];

const rules = (id, extra = {}) => ({
  name: `s43c-${id}`,
  slug: `s43c-${id}`,
  kind: 'rules',
  ruleIds: [RID.ruleOn],
  ...extra,
});
const proxyRulesExisting = (extra = {}) =>
  ex('rules', {
    config: { ruleType: 'proxy', behavior: 'domain', format: 'yaml' },
    ruleIds: [RID.ruleDomain],
    rulePolicies: { x: 'DIRECT' },
    options: { mixedPort: 1 },
    collection: 'oldc',
    ...extra,
  });

export const RULES_CASES = [
  { id: 'R0-minimal', input: rules('r0a') },
  { id: 'R1-config-string', input: rules('r1a', { config: 'str' }) },
  { id: 'R1-config-array', input: rules('r1b', { config: [] }) },
  { id: 'R1-config-null', input: rules('r1c', { config: null }) },
  { id: 'R1-config-number', input: rules('r1d', { config: 5 }) },
  {
    id: 'R1-update-no-config',
    input: { ruleIds: [RID.ruleDomain] },
    existing: proxyRulesExisting(),
  },
  {
    id: 'R1-update-with-config',
    input: { config: { behavior: 'domain', format: 'yaml', ruleType: 'replace' } },
    existing: proxyRulesExisting(),
  },
  { id: 'R1-update-no-ruleIds', input: {}, existing: proxyRulesExisting() },
  { id: 'R2-unknown-ruletype', input: rules('r2a', { config: { ruleType: 'bogus' } }) },
  { id: 'R2-null-ruletype', input: rules('r2b', { config: { ruleType: null } }) },
  {
    id: 'R2-update-ruletype-immutable',
    input: { config: { ruleType: 'replace' }, ruleIds: [RID.ruleLegado, RID.ruleOn] },
    existing: proxyRulesExisting(),
  },
  {
    id: 'R2-update-legado-existing',
    input: { config: { ruleType: 'proxy' }, ruleIds: [RID.ruleLegado] },
    existing: ex('rules', { config: { ruleType: 'replace' }, ruleIds: [RID.ruleLegado] }),
  },
  {
    id: 'R2-update-existing-no-ruletype',
    input: { ruleIds: [RID.ruleOn] },
    existing: ex('rules', { config: {} }),
  },
  { id: 'R3-behavior-bad', input: rules('r3a', { config: { behavior: '../x', format: 'bad' } }) },
  {
    id: 'R3-behavior-domain',
    input: rules('r3b', { config: { behavior: 'domain', format: 'yaml' }, ruleIds: [3, 1] }),
  },
  { id: 'R3-behavior-number', input: rules('r3c', { config: { behavior: 1, format: null } }) },
  { id: 'R4-ruleids-not-array', input: rules('r4a', { ruleIds: 'x' }) },
  { id: 'R4-ruleids-null', input: rules('r4b', { ruleIds: null }) },
  {
    id: 'R4-ruleids-filter',
    input: rules('r4c', { ruleIds: [0, -1, 'x', 1.5, RID.ruleOn, RID.ruleOn, String(RID.ruleOn)] }),
  },
  { id: 'R4-missing', input: rules('r4d', { ruleIds: [999, RID.ruleOn] }) },
  { id: 'R4-not-rules', input: rules('r4e', { ruleIds: [RID.tvOn, RID.ruleOn] }) },
  { id: 'R4-type-mismatch', input: rules('r4f', { ruleIds: [RID.ruleLegado, RID.ruleOn] }) },
  { id: 'R4-disabled', input: rules('r4g', { ruleIds: [RID.ruleOff] }) },
  { id: 'R4-behavior-mismatch', input: rules('r4h', { ruleIds: [RID.ruleDomain, RID.ruleOn] }) },
  { id: 'R4-none-valid', input: rules('r4i', { ruleIds: [999, RID.tvOn] }) },
  { id: 'R4-empty', input: rules('r4j', { ruleIds: [] }) },
  {
    id: 'R5-legado',
    input: rules('r5a', {
      config: { ruleType: 'replace', behavior: 'domain', format: 'yaml', apiKey: 'x' },
      ruleIds: [RID.ruleLegado, RID.ruleOn],
      rulePolicies: { a: 'b' },
      options: { mixedPort: 1 },
    }),
  },
  {
    id: 'R5-legado-toc-mismatch',
    input: rules('r5b', { config: { ruleType: 'toc' }, ruleIds: [RID.ruleLegado] }),
  },
  {
    id: 'R6-extra-config-keys',
    input: rules('r6a', { config: { behavior: 'classical', apiKey: 'k', accessToken: 't' } }),
  },
];

const tvbox = (id, extra = {}) => ({
  name: `s43c-${id}`,
  slug: `s43c-${id}`,
  kind: 'tvbox',
  ...extra,
});
const tvExisting = (extra = {}) =>
  ex('tvbox', {
    config: { sources: [], customResourceIds: [RID.tvOn] },
    collection: 'oldc',
    ruleIds: [1],
    rulePolicies: { a: 'b' },
    options: { mixedPort: 1 },
    ...extra,
  });

export const TVBOX_CASES = [
  { id: 'T1-empty-object', input: tvbox('t1a', { config: {} }) },
  { id: 'T1-missing-config', input: tvbox('t1b') },
  { id: 'T1-json-string', input: tvbox('t1c', { config: '{"customResourceIds":[5]}' }) },
  { id: 'T1-bad-json', input: tvbox('t1d', { config: '{bad' }) },
  { id: 'T1-empty-string', input: tvbox('t1e', { config: '' }) },
  { id: 'T1-json-array-string', input: tvbox('t1f', { config: '[1]' }) },
  { id: 'T1-array', input: tvbox('t1g', { config: [] }) },
  { id: 'T1-number', input: tvbox('t1h', { config: 3 }) },
  { id: 'T1-null-config', input: tvbox('t1i', { config: null }) },
  { id: 'T1-content', input: tvbox('t1j', { content: { customResourceIds: [RID.tvOn] } }) },
  {
    id: 'T1-config-over-content',
    input: tvbox('t1k', { config: { customResourceIds: [] }, content: '{bad' }),
  },
  { id: 'T1-update-fallback', input: {}, existing: tvExisting() },
  { id: 'T1-update-override', input: { config: { sources: 'x' } }, existing: tvExisting() },
  {
    id: 'T2-custom-resources',
    input: tvbox('t2a', {
      config: { customResourceIds: [999, RID.ruleOn, RID.tvOff, RID.tvOn, 'bad'] },
    }),
  },
  {
    id: 'T3-spec-errors',
    input: tvbox('t3a', {
      config: {
        sources: [{ name: 'a' }, { url: 'ftp://x' }, 3],
        customResourceIds: 'x',
        options: 'x',
      },
    }),
  },
  {
    id: 'T3-bad-json-then-spec',
    input: tvbox('t3b', { config: '{"sources":', accessToken: 'abc' }),
  },
  {
    id: 'T4-collection-from-existing',
    input: { collection: 'newc', config: {} },
    existing: tvExisting({ collection: 'keepc' }),
  },
  {
    id: 'T4-existing-other-kind-config',
    input: {},
    existing: ex('tvbox', { config: { subscriptions: ['x'] } }),
  },
];

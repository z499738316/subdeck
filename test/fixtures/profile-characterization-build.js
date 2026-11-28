/*
 * buildProfileContent 用例矩阵（S4-2 特征测试，B 系列）。
 * 每个用例：{ id, aggregate, options }；所有启用订阅都已预建固定 slug 的隐藏链接，
 * 输出逐字节确定。无隐藏链接的 createLinks 路径不在这里，由测试文件单独占位比对。
 */
import { SUB, TOKENS } from './profile-characterization.js';

const BASE = 'https://deck.example';

/*
 * 发布口径收口后，profile 的 rule-provider 使用 profile 自身 slug + token；
 * 预览/特征用例的聚合对象需要携带稳定身份，否则生成器无法给出 provider 路径。
 * 这里固定一个合成 slug 与假 token，保证输出逐字节确定。
 */
export const PROFILE_SCOPE = { slug: 'char-profile', accessToken: TOKENS.ruleAgg };

function typicalConfig() {
  return {
    subscriptions: [SUB.main, { name: SUB.backup, interval: 1800 }, SUB.free],
    rules: [{ type: 'aggregate', id: 9101 }, 9002, { id: 9001, interval: 7200 }],
    groups: [
      { name: 'PROXY', type: 'select', members: ['AUTO', 'FB', 'LB', 'DIRECT', SUB.main] },
      { name: 'AUTO', type: 'url-test', members: [SUB.main, SUB.backup] },
      {
        name: 'FB',
        type: 'fallback',
        testUrl: 'https://probe.example/204',
        interval: 120,
        members: [SUB.free, 'AUTO', 'REJECT'],
      },
      { name: 'LB', type: 'load-balance', interval: 600, members: [SUB.backup, SUB.free] },
      { name: 'DIRECT' },
      { name: 'REJECT' },
    ],
    settings: { mode: 'global', 'allow-lan': true, 'log-level': 'debug', 'mixed-port': 7999 },
    final: 'FB',
  };
}

function typicalCases() {
  const aggregate = { name: 'char-典型整包', config: typicalConfig() };
  const list = [
    { id: 'B1-typical', aggregate, options: { baseUrl: BASE } },
    { id: 'B2-mask-true', aggregate, options: { maskTokens: true } },
    { id: 'B2-mask-false', aggregate, options: { maskTokens: false } },
    { id: 'B4-links-exist-create-true', aggregate, options: { createLinks: true, baseUrl: BASE } },
    {
      id: 'B4-links-exist-create-false',
      aggregate,
      options: { createLinks: false, baseUrl: BASE },
    },
  ];
  const bases = ['', BASE, `${BASE}///`, `  ${BASE}  `];
  bases.forEach((baseUrl, index) => {
    list.push({ id: `B3-base-${index}`, aggregate, options: { baseUrl, maskTokens: true } });
  });
  return list;
}

function rawConfigCases() {
  const config = {
    subscriptions: [{ name: SUB.main, interval: 10 }],
    rules: [{ type: 'resource', id: 9002, interval: 5 }],
    groups: [
      {
        name: 'PROXY',
        type: 'url-test',
        builtin: false,
        members: [
          { type: 'group', name: 'DIRECT' },
          { type: 'subscription', name: SUB.main },
          { type: 'group', name: 'NOPE' },
          { type: 'subscription', name: 'NOSUB' },
        ],
        testUrl: '',
        interval: 'x',
      },
      { name: 'DIRECT', type: 'select', builtin: true, members: [] },
    ],
    settings: { mode: 'a b', ipv6: 'x:y' },
    final: 'GHOST',
  };
  return [
    { id: 'B5-normalize-false', aggregate: { name: 'raw', config }, options: { normalize: false } },
    {
      id: 'B5-normalize-false-no-groups',
      aggregate: { name: 'raw2', config: { subscriptions: [{ name: SUB.free }] } },
      options: { normalize: false },
    },
  ];
}

function emptyCases() {
  return [
    {
      id: 'B6-subscriptions-only',
      aggregate: { name: 'subs', config: { subscriptions: [SUB.main] } },
    },
    { id: 'B7-empty-config', aggregate: { name: 'e', config: {} } },
    { id: 'B7-null-aggregate', aggregate: null },
    { id: 'B7-deleted-rule-only', aggregate: { name: 'd', config: { rules: [99999] } } },
    {
      id: 'B8-all-disabled',
      aggregate: {
        name: 'off',
        config: {
          subscriptions: [SUB.off, SUB.off2],
          rules: [9004, { type: 'aggregate', id: 9102 }],
        },
      },
    },
  ];
}

function skipCases() {
  const rawSkip = {
    subscriptions: [{ name: SUB.ctlOff }, { name: SUB.main }],
    rules: [
      { type: 'resource', id: 99999, name: '' },
      { type: 'resource', id: 9005, name: 'char-gone\nx' },
      { type: 'aggregate', id: 9103, name: '' },
      { type: 'resource', id: 9012, name: '' },
      { type: 'resource', id: 9003, name: '' },
    ],
    groups: [],
    settings: {},
    final: 'DIRECT',
  };
  return [
    {
      id: 'B9-skips-normalized',
      aggregate: {
        name: 'skip',
        config: {
          subscriptions: [SUB.main, SUB.off],
          rules: [9001, 9004, { type: 'aggregate', id: 9102 }, 9012],
        },
      },
    },
    {
      id: 'B9-skips-raw',
      aggregate: { name: 'skip-raw', config: rawSkip },
      options: { normalize: false },
    },
  ];
}

function chainCases() {
  const groups = [
    { name: 'B', members: ['A'] },
    { name: 'A', members: [SUB.off] },
    { name: 'PROXY', members: [SUB.main, 'B'] },
  ];
  return [
    {
      id: 'B10-chain',
      aggregate: { name: 'chain', config: { subscriptions: [SUB.main, SUB.off], groups } },
    },
    {
      id: 'B10-chain-final',
      aggregate: {
        name: 'chain',
        config: { subscriptions: [SUB.main, SUB.off], groups, final: 'B' },
      },
    },
  ];
}

function policyCases() {
  const subs = [SUB.main, SUB.off];
  const rules = [9002];
  return [
    {
      id: 'B11-policy-proxy',
      aggregate: {
        name: 'p1',
        config: {
          subscriptions: subs,
          rules,
          groups: [{ name: 'PROXY', members: [SUB.main] }],
          final: 'DIRECT',
        },
      },
    },
    {
      id: 'B11-policy-final',
      aggregate: {
        name: 'p2',
        config: {
          subscriptions: subs,
          rules,
          groups: [
            { name: 'PROXY', members: [SUB.off] },
            { name: 'G', type: 'select', members: [SUB.main] },
          ],
          final: 'G',
        },
      },
    },
    {
      id: 'B11-policy-direct',
      aggregate: {
        name: 'p3',
        config: {
          subscriptions: subs,
          rules,
          groups: [{ name: 'G', members: [SUB.main] }],
          final: 'REJECT',
        },
      },
    },
  ];
}

function namingCases() {
  return [
    {
      id: 'B12-file-names',
      aggregate: {
        name: 'names',
        config: {
          subscriptions: [SUB.cjkA, SUB.cjkB, SUB.dotA, SUB.dotB, SUB.long],
          rules: [9008, 9009, 9010, 9011],
        },
      },
    },
    {
      id: 'B13-behavior-format',
      aggregate: {
        name: 'bf',
        config: {
          rules: [9007, 9003, { type: 'aggregate', id: 9105 }, { type: 'aggregate', id: 9106 }],
        },
      },
    },
  ];
}

function commentCases() {
  const config = { subscriptions: [SUB.free] };
  const names = ['x\r\ny', 'a\u0000\u0001\u007fb', '~\u0080', undefined, 'n{{BASE}}"\\#'];
  const list = names.map((name, index) => ({
    id: `B14-comment-${index}`,
    aggregate: name === undefined ? { config } : { name, config },
  }));
  list.push({
    id: 'B14-inject',
    aggregate: {
      name: 'inject',
      config: {
        subscriptions: [SUB.inject],
        groups: [
          {
            name: 'g"\\: #{{BASE}}',
            type: 'url-test',
            testUrl: 'https://t.example/?a="b"#c',
            members: [SUB.inject],
          },
        ],
        final: 'g"\\: #{{BASE}}',
      },
    },
    options: { baseUrl: '' },
  });
  return list;
}

function withProfileScope(item) {
  if (!item.aggregate) return item;
  return { ...item, aggregate: { ...item.aggregate, ...PROFILE_SCOPE } };
}

export const BUILD_CASES = [
  ...typicalCases(),
  ...rawConfigCases(),
  ...emptyCases(),
  ...skipCases(),
  ...chainCases(),
  ...policyCases(),
  ...namingCases(),
  ...commentCases(),
].map(withProfileScope);

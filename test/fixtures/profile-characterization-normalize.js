/*
 * normalizeProfileConfig 用例矩阵（S4-2 特征测试，N 系列）。
 * 每个用例：{ id, raw, options?, noArgs? }；options 不含 warnings/errors/fieldErrors，
 * 由执行器统一注入并一起快照。
 */
import { SUB } from './profile-characterization.js';

const EMOJI = '\u{1F600}';
const URL_PREFIX = 'https://e.example/';
const CONTROL_POINTS = [0x00, 0x1f, 0x20, 0x2c, 0x7e, 0x7f, 0x80];

const hex = (code) => code.toString(16).padStart(2, '0');

function groupsWithoutProxy() {
  return [{ name: 'G1', type: 'select', members: ['DIRECT'] }];
}

function fullPrevious() {
  return {
    subscriptions: [{ name: SUB.main, interval: 7200 }],
    rules: [{ type: 'resource', id: 9002, interval: 3600 }],
    groups: [
      { name: 'PROXY', type: 'select', members: [{ type: 'subscription', name: SUB.main }] },
      { name: 'AUTO', type: 'url-test', members: [SUB.main], interval: 600 },
    ],
    settings: { 'mixed-port': 'abc', mode: 'global', ipv6: true, dns: 'x' },
    final: 'AUTO',
  };
}

const DEFAULTS = [
  { id: 'N1-empty-object', raw: {} },
  { id: 'N1-null', raw: null },
  { id: 'N1-array', raw: [] },
  { id: 'N1-string', raw: 'str' },
  { id: 'N1-number', raw: 42 },
  { id: 'N1-no-args', noArgs: true },
];

function finalCases() {
  const list = [undefined, null, '', '  '].map((final, index) => ({
    id: `N2-final-default-${index}`,
    raw: { groups: groupsWithoutProxy(), final },
  }));
  list.push({
    id: 'N2-final-default-non-strict',
    raw: { groups: groupsWithoutProxy() },
    options: { strict: false },
  });
  for (const final of [' PROXY ', 'REJECT', 'DIRECT', 'AUTO', 'NOPE']) {
    list.push({ id: `N3-final-${final.trim()}`, raw: { final } });
  }
  return list;
}

function previousCases() {
  return [
    {
      id: 'N4-only-settings',
      raw: { settings: { mode: 'direct' } },
      options: { previous: fullPrevious() },
    },
    { id: 'N4-only-final', raw: { final: 'PROXY' }, options: { previous: fullPrevious() } },
    {
      id: 'N4-only-groups',
      raw: { groups: [{ name: 'X', members: ['REJECT'] }] },
      options: { previous: fullPrevious() },
    },
    { id: 'N4-previous-array', raw: { final: 'DIRECT' }, options: { previous: [1, 2] } },
    { id: 'N4-previous-null', raw: { settings: { ipv6: '1' } }, options: { previous: null } },
    {
      id: 'N4-explicit-null',
      raw: { subscriptions: null, rules: null, groups: null, settings: null, final: null },
      options: { previous: fullPrevious() },
    },
    {
      id: 'N4-raw-overrides-previous-setting',
      raw: { settings: { 'mixed-port': '7000' } },
      options: { previous: fullPrevious() },
    },
  ];
}

function messyConfig() {
  return {
    subscriptions: [SUB.main, '', SUB.main, SUB.off],
    rules: [9001, 0, 9001, 9004, 9999],
    groups: [
      { name: 'PROXY', type: 'bogus', members: ['AUTO', 'ghost', SUB.main] },
      { name: 'AUTO', type: 'url-test', testUrl: 'ftp://x', members: [SUB.main, 'nope'] },
      { name: '', members: [] },
    ],
    settings: { 'mixed-port': 0, ipv6: 'maybe', mode: 'RULE' },
    final: 'NOPE',
  };
}

function strictCases() {
  return [
    { id: 'N5-strict-true', raw: messyConfig() },
    { id: 'N5-strict-false', raw: messyConfig(), options: { strict: false } },
  ];
}

function subscriptionCases() {
  const many = Array.from({ length: 21 }, (_, index) => `char-s${index}`);
  return [
    { id: 'N6-not-array-object', raw: { subscriptions: { a: 1 } } },
    { id: 'N6-not-array-string', raw: { subscriptions: 'abc' } },
    { id: 'N6-over-limit', raw: { subscriptions: many } },
    {
      id: 'N6-entries',
      raw: {
        subscriptions: [
          ' char-trim ',
          { name: 123 },
          5,
          EMOJI.repeat(128),
          EMOJI.repeat(129),
          'char-a,b',
          SUB.main,
          { name: SUB.main },
          SUB.off,
          { name: 'char-i1', interval: 'abc' },
          { name: 'char-i2', interval: '7200' },
          { name: 'char-i3', interval: 30 },
          { name: 'char-i4' },
          { name: 'char-i5', interval: 99999999 },
          null,
        ],
      },
    },
  ];
}

function ruleCases() {
  const many = Array.from({ length: 51 }, (_, index) => 9001 + (index % 3));
  return [
    { id: 'N7-not-array', raw: { rules: { id: 1 } } },
    { id: 'N7-over-limit', raw: { rules: many } },
    {
      id: 'N7-entries',
      raw: {
        rules: [
          9001,
          '9002',
          ' 9003 ',
          { type: 'aggregate', id: 9101, name: '入参名' },
          { id: 9007, interval: 120 },
          { type: 'aggregate', id: 9001 },
          [],
          0,
          -1,
          '1.5',
          { type: 'aggregate', id: 'x' },
          9001,
          99999,
          { type: 'aggregate', id: 99999 },
          9005,
          9006,
          { type: 'aggregate', id: 9103 },
          { type: 'aggregate', id: 9104 },
          9004,
          { type: 'aggregate', id: 9102 },
          { type: 'aggregate', id: 9105, interval: 'x' },
          { type: 'aggregate', id: 9106 },
        ],
      },
    },
  ];
}

function testUrlGroups() {
  return [
    { name: 'U0', type: 'url-test', testUrl: '' },
    { name: 'U1', type: 'url-test', testUrl: 'ftp://x.example/' },
    { name: 'U2', type: 'url-test', testUrl: 'http://u:p@h.example/' },
    { name: 'U3', type: 'url-test', testUrl: URL_PREFIX + 'a'.repeat(500 - URL_PREFIX.length) },
    { name: 'U4', type: 'url-test', testUrl: URL_PREFIX + 'a'.repeat(501 - URL_PREFIX.length) },
    { name: 'U5', type: 'url-test', testUrl: 'not a url' },
    { name: 'U6', type: 'fallback', testUrl: ' https://ok.example/204 ', interval: 'x' },
  ];
}

function groupShellCases() {
  const many = Array.from({ length: 21 }, (_, index) => ({
    name: `G${index}`,
    members: ['DIRECT'],
  }));
  return [
    { id: 'N8-not-array', raw: { groups: 'abc' } },
    { id: 'N8-over-limit', raw: { groups: many } },
    {
      id: 'N8-shells',
      raw: {
        groups: [
          null,
          [],
          'str',
          { name: '  ' },
          { name: 'g'.repeat(41) },
          { name: 'g'.repeat(40), members: ['DIRECT'] },
          { name: EMOJI.repeat(40), members: ['DIRECT'] },
          { name: 'a,b' },
          { name: 'DUP', members: ['DIRECT'] },
          { name: 'DUP' },
          { name: 'DIRECT', type: 'url-test', members: ['REJECT'] },
          { name: 'REJECT' },
          { name: 'T1', type: 'weird', members: ['DIRECT'] },
          { name: 'T2', type: null, members: ['DIRECT'] },
          { name: 'M1', members: 'DIRECT' },
          { name: 'M2' },
          { name: 'LB', type: 'load-balance', interval: 30, members: ['DIRECT'] },
        ],
      },
    },
    { id: 'N8-test-urls', raw: { groups: testUrlGroups() } },
  ];
}

function memberCases() {
  const dupes = Array.from({ length: 51 }, () => 'DIRECT');
  return [
    {
      id: 'N9-members',
      raw: {
        subscriptions: [SUB.main, 'SAME'],
        groups: [
          { name: 'SAME', members: ['DIRECT'] },
          {
            name: 'PROXY',
            members: [
              'DIRECT',
              ' REJECT ',
              'SAME',
              SUB.main,
              { type: 'foo', name: SUB.main },
              { type: 'builtin', name: 'PROXY' },
              { type: 'group', name: 'NOGROUP' },
              { type: 'subscription', name: 'NOSUB' },
              'UNKNOWN',
              '',
              { type: 'group' },
              null,
              SUB.main,
              { type: 'subscription', name: SUB.main },
              { type: 'group', name: 'DIRECT' },
            ],
          },
        ],
      },
    },
    { id: 'N9-over-limit', raw: { groups: [{ name: 'BIG', members: dupes }] } },
  ];
}

function cycleCases() {
  const twoCycle = [
    { name: 'A', members: ['B'] },
    { name: 'B', members: ['A', 'DIRECT'] },
  ];
  return [
    { id: 'N10-two-cycle', raw: { groups: twoCycle } },
    { id: 'N10-self-cycle', raw: { groups: [{ name: 'A', members: ['A', 'DIRECT'] }] } },
    {
      id: 'N10-three-cycle',
      raw: {
        groups: [
          { name: 'A', members: ['B'] },
          { name: 'B', members: ['C'] },
          { name: 'C', members: ['A'] },
          { name: 'D', members: ['D'] },
        ],
      },
    },
    { id: 'N10-cycle-non-strict', raw: { groups: twoCycle }, options: { strict: false } },
    { id: 'N10-cycle-after-rejected', raw: { groups: [{ name: '' }, ...twoCycle] } },
    { id: 'N10-default-template', raw: { groups: undefined } },
  ];
}

function settingsCases() {
  const list = [];
  const ports = ['7891', ' 7891 ', '7a', 0, 65536, 1.5, 7890.0, 65535, 1, true];
  ports.forEach((value, index) => {
    list.push({ id: `N11-port-${index}`, raw: { settings: { 'mixed-port': value } } });
  });
  const bools = ['TRUE', ' false ', '1', '0', 1, 0, 'yes', 2, null, false];
  bools.forEach((value, index) => {
    list.push({ id: `N11-bool-${index}`, raw: { settings: { 'allow-lan': value, ipv6: value } } });
  });
  const enums = ['RULE', ' global ', 'bogus', 'direct', null];
  enums.forEach((value, index) => {
    list.push({ id: `N11-enum-${index}`, raw: { settings: { mode: value, 'log-level': value } } });
  });
  list.push({
    id: 'N11-unknown-key',
    raw: { settings: { dns: { enable: true }, 'tcp-concurrent': false } },
  });
  list.push({ id: 'N11-settings-array', raw: { settings: [1, 2] } });
  list.push({ id: 'N11-settings-null', raw: { settings: null } });
  list.push({
    id: 'N11-key-order',
    raw: { settings: { 'tcp-concurrent': false, mode: 'global', 'mixed-port': 1234 } },
  });
  return list;
}

function controlCharCases() {
  const list = [];
  for (const code of CONTROL_POINTS) {
    const ch = String.fromCharCode(code);
    list.push({ id: `N12-sub-${hex(code)}`, raw: { subscriptions: [`s${ch}t`] } });
    list.push({
      id: `N12-group-${hex(code)}`,
      raw: { groups: [{ name: `g${ch}h`, members: ['DIRECT'] }] },
    });
  }
  return list;
}

function combinedCase() {
  return {
    id: 'N13-error-order',
    raw: {
      final: 'GHOST',
      settings: { mode: 'bad', 'mixed-port': '0' },
      groups: [
        { name: 'X', type: 'bad', members: ['Y', 'nope'] },
        { name: 'Y', members: ['X'] },
        { name: '' },
      ],
      rules: [0, 9004],
      subscriptions: ['', SUB.off],
    },
  };
}

export const NORMALIZE_CASES = [
  ...DEFAULTS,
  ...finalCases(),
  ...previousCases(),
  ...strictCases(),
  ...subscriptionCases(),
  ...ruleCases(),
  ...groupShellCases(),
  ...memberCases(),
  ...cycleCases(),
  ...settingsCases(),
  ...controlCharCases(),
  combinedCase(),
];

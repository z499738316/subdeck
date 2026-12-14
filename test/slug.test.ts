import assert from 'node:assert/strict';
import test from 'node:test';

import {
  aggregateSlugPrefix,
  allocateSlug,
  buildSlug,
  ensureUnique,
  isReservedSlug,
  isValidSlug,
  planSlugAssignments,
  RESERVED_SLUGS,
  resourceSlugPrefix,
  SLUG_PREFIXES,
  slugifyName,
} from '../src/shared/slug.js';

const BASE_MAX_LENGTH = 48;
const FINAL_MAX_LENGTH = 56;
type AllocateOptions = {
  prefix?: string;
  exists?: (candidate: string) => boolean;
  maxLength?: number;
  randomSuffix?: () => string;
  attempts?: number;
};
type PrefixCase = { label: string; args: [string, string]; expected: string };
type PlanRow = { id: number; name?: unknown; oldSlug?: string };
const DEFAULT_RESERVED_SLUGS = [
  'subdeck',
  'api',
  'deck',
  'mcp',
  'sub',
  'rules',
  'tvbox',
  'booksource',
  'profile',
  'cc',
  'raw',
  'opml',
  'assets',
  'favicon.ico',
];

// 产品 AC：isValidSlug 只看语法；这里用独立形状正则筛出“语法合法的保留字”，
// 只用于断言 buildSlug 的生成结果仍会回退。
const SLUG_SYNTAX = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const SYNTACTIC_RESERVED_SLUGS = RESERVED_SLUGS.filter(
  (word) =>
    typeof word === 'string' &&
    word.length > 0 &&
    word.length <= FINAL_MAX_LENGTH &&
    SLUG_SYNTAX.test(word),
);

// 公开链接直接暴露 slug，任何生成结果都必须是合法 slug（空串除外）。
function assertGenerated(value: string) {
  assert.equal(typeof value, 'string');
  assert.notEqual(value, '', '生成结果不应为空串');
  assert.equal(isValidSlug(value), true, `生成结果不是合法 slug: ${value}`);
  assert.ok(value.length <= FINAL_MAX_LENGTH);
}

test('模块只提供约定的命名导出', async () => {
  const namespace = await import('../src/shared/slug.js');
  assert.equal('default' in namespace, false);
  assert.deepEqual(Object.keys(namespace).sort(), [
    'RESERVED_SLUGS',
    'SLUG_PREFIXES',
    'aggregateSlugPrefix',
    'allocateSlug',
    'buildSlug',
    'ensureUnique',
    'isReservedSlug',
    'isValidSlug',
    'planSlugAssignments',
    'resourceSlugPrefix',
    'slugifyName',
  ]);
});

test('RESERVED_SLUGS 与方案 §7.2 一致且被冻结', () => {
  assert.equal(Object.isFrozen(RESERVED_SLUGS), true);
  assert.deepEqual([...RESERVED_SLUGS].sort(), [...DEFAULT_RESERVED_SLUGS].sort());
});

test('SLUG_PREFIXES 固定 17 个前缀、顺序稳定且被冻结', () => {
  assert.equal(Object.isFrozen(SLUG_PREFIXES), true);
  assert.deepEqual(
    [...SLUG_PREFIXES],
    [
      'rules',
      'rules-replace',
      'rules-toc',
      'tvbox',
      'booksrc',
      'opml',
      'raw',
      'ai',
      'sub',
      'tvbox-agg',
      'booksrc-agg',
      'profile',
      'cc',
      'mcp',
      'mcp-agg',
      'status',
      // 文件聚合（OPML/raw）使用独立前缀，避免命中旧 opml-*/raw-* 资源 slug。
      'file',
    ],
  );
  assert.equal(SLUG_PREFIXES.length, 17);
});

test('isReservedSlug：精确匹配保留字', () => {
  for (const word of RESERVED_SLUGS) {
    assert.equal(isReservedSlug(word), true, `保留字未命中: ${word}`);
  }
  for (const value of ['', 'api-2', 'API', 'subdeck-xyz', 'favicon', null, undefined, 42, {}, []]) {
    assert.equal(isReservedSlug(value), false);
  }
});

const SLUGIFY_CASES = [
  { label: 'C1 纯中文得到空串', input: '我的书源', expected: '' },
  { label: 'C3 空格分词', input: 'Hello World', expected: 'hello-world' },
  { label: 'C4 连续符号压成单个连字符', input: 'a___b!!!c', expected: 'a-b-c' },
  { label: 'C5 NFKD 后去掉组合音标', input: 'Café 规则', expected: 'cafe' },
  { label: 'C6 中文与符号得到空串', input: '规则/代理', expected: '' },
  {
    label: 'C7 超长名称截断到 48',
    input: 'a'.repeat(60),
    expected: 'a'.repeat(BASE_MAX_LENGTH),
  },
  {
    label: 'C7 截断落在连字符时去掉尾部连字符',
    input: `${'a'.repeat(BASE_MAX_LENGTH - 1)} b`,
    expected: 'a'.repeat(BASE_MAX_LENGTH - 1),
  },
  { label: 'C8 去掉首尾连字符并合并连续连字符', input: '-Hello--World-', expected: 'hello-world' },
  { label: '空字符串', input: '', expected: '' },
  { label: 'null 回退空串', input: null, expected: '' },
  { label: 'undefined 回退空串', input: undefined, expected: '' },
  { label: '纯符号', input: '!!!', expected: '' },
  { label: '纯数字保留', input: '规则 42', expected: '42' },
  // 产品 AC + test-plan S8：保留字只约束生成结果，不改变纯转换结果。
  { label: 'S8 保留字原样转换', input: 'subdeck', expected: 'subdeck' },
];

for (const { label, input, expected } of SLUGIFY_CASES) {
  test(`slugifyName：${label}`, () => {
    const result = slugifyName(input);
    assert.equal(result, expected);
    if (expected !== '') assertGenerated(result);
  });
}

test('slugifyName：maxLength 参数支持 3–56', () => {
  assert.equal(slugifyName('a'.repeat(60), 24), 'a'.repeat(24));
  assert.equal(slugifyName('a'.repeat(56), 56), 'a'.repeat(56));
  assert.equal(slugifyName('abcd', 3), 'abc');
  assert.equal(slugifyName('ab', 3), 'ab');
  assert.equal(slugifyName('abc-', 3), 'abc');
  for (const bad of [2, 57, 3.5, '24', null]) {
    assert.throws(() => slugifyName('x', bad as number & string), TypeError);
  }
});

const BUILD_CASES = [
  {
    label: 'C2 中文回退到 prefix-id',
    options: { name: '我的书源', prefix: 'booksrc', id: 3 },
    expected: 'booksrc-3',
  },
  {
    label: 'C11 保留字 api 回退',
    options: { name: 'api', prefix: 'tvbox', id: 12 },
    expected: 'tvbox-12',
  },
  {
    label: 'S9 保留字 subdeck 回退到 raw-7',
    options: { name: 'subdeck', prefix: 'raw', id: 7 },
    expected: 'raw-7',
  },
  {
    label: 'C11 保留字大小写归一后仍回退',
    options: { name: 'Subdeck', prefix: 'rules', id: 1 },
    expected: 'rules-1',
  },
  {
    label: '可用名称直接作为 slug',
    options: { name: 'Hello World', prefix: 'unused', id: 1 },
    expected: 'hello-world',
  },
  {
    label: 'null 名称回退',
    options: { name: null, prefix: 'booksrc', id: 9 },
    expected: 'booksrc-9',
  },
  {
    label: 'undefined 名称回退',
    options: { name: undefined, prefix: 'booksrc', id: 10 },
    expected: 'booksrc-10',
  },
  {
    label: '空名称回退',
    options: { name: '', prefix: 'booksrc', id: 11 },
    expected: 'booksrc-11',
  },
];

for (const { label, options, expected } of BUILD_CASES) {
  test(`buildSlug：${label}`, () => {
    const result = buildSlug(options);
    assert.equal(result, expected);
    assertGenerated(result);
  });
}

test('buildSlug：默认 maxLength=56 时 50 字符回退结果仍合法', () => {
  // 基础名上限仍是 48；回退结果 <prefix>-<id> 只需要 ≤56。
  const result = buildSlug({ name: '中文', prefix: 'a'.repeat(48), id: 1 });
  assert.equal(result, `${'a'.repeat(48)}-1`);
  assert.equal(result.length, 50);
  assertGenerated(result);
});

test('buildSlug：maxLength 同时约束基础名与回退', () => {
  assert.equal(
    buildSlug({ name: 'a'.repeat(30), prefix: 'src', id: 1, maxLength: 24 }),
    'a'.repeat(24),
  );
  assert.equal(buildSlug({ name: 'a'.repeat(60), prefix: 'src', id: 1, maxLength: 24 }).length, 24);
  assert.equal(buildSlug({ name: '中文', prefix: 'src', id: 1, maxLength: 24 }), 'src-1');
  assert.equal(buildSlug({ name: '中文', prefix: 'x', id: 1, maxLength: 3 }), 'x-1');
  assert.throws(() => buildSlug({ name: '中文', prefix: 'src', id: 10, maxLength: 3 }), TypeError);
  assert.throws(
    () => buildSlug({ name: '中文', prefix: 'a'.repeat(24), id: 1, maxLength: 24 }),
    TypeError,
  );
  assert.throws(() => buildSlug({ name: '中文', prefix: 'ok', id: 1, maxLength: 2 }), TypeError);
});

test('buildSlug：默认保留字命中时全部回退', () => {
  for (const word of RESERVED_SLUGS) {
    // favicon.ico 不是合法 slug，slugifyName 永远产不出它。
    if (!SLUG_SYNTAX.test(word)) continue;
    const result = buildSlug({ name: word, prefix: 'ns', id: 1 });
    assert.equal(result, 'ns-1', `保留字 ${word} 必须回退`);
    assertGenerated(result);
  }
});

test('buildSlug：自定义 reserved 支持数组与 Set', () => {
  const fromArray = buildSlug({ name: 'custom', prefix: 'ns', id: 1, reserved: ['custom'] });
  const fromSet = buildSlug({
    name: 'custom',
    prefix: 'ns',
    id: 2,
    reserved: new Set(['custom']),
  });
  const notReserved = buildSlug({ name: 'custom', prefix: 'ns', id: 3, reserved: [] });
  assert.equal(fromArray, 'ns-1');
  assert.equal(fromSet, 'ns-2');
  assert.equal(notReserved, 'custom');
  for (const result of [fromArray, fromSet, notReserved]) assertGenerated(result);
});

test('SEC-P1-08 buildSlug 保留字兜底始终包含默认保留字', () => {
  const cases = [
    {
      label: 'reserved 为空数组也不能放行 api',
      options: { name: 'api', prefix: 'x', id: 1, reserved: [] },
      expected: 'x-1',
    },
    {
      label: 'reserved 为空 Set 也不能放行 api',
      options: { name: 'api', prefix: 'x', id: 2, reserved: new Set<string>() },
      expected: 'x-2',
    },
    {
      label: 'reserved 为 [] 也不能放行 subdeck',
      options: { name: 'subdeck', prefix: 'x', id: 3, reserved: [] },
      expected: 'x-3',
    },
    // 自定义保留字与默认保留字取并集：两类都会回退。
    {
      label: '自定义保留字命中回退',
      options: { name: 'custom', prefix: 'x', id: 4, reserved: ['custom'] },
      expected: 'x-4',
    },
    {
      label: '自定义保留字与默认保留字并集',
      options: { name: 'api', prefix: 'x', id: 5, reserved: new Set(['custom']) },
      expected: 'x-5',
    },
  ];
  for (const { label, options, expected } of cases) {
    const result = buildSlug(options);
    assert.equal(result, expected, label);
    assertGenerated(result);
  }
  // 并集不影响非保留字：reserved: [] 时名称照常直接使用。
  const passthrough = buildSlug({ name: 'custom', prefix: 'x', id: 6, reserved: [] });
  assert.equal(passthrough, 'custom');
  assertGenerated(passthrough);
});

test('SEC-P1-08 语法合法的保留字经 buildSlug 全部回退且结果合法', () => {
  assert.ok(SYNTACTIC_RESERVED_SLUGS.length > 0);
  for (const word of SYNTACTIC_RESERVED_SLUGS) {
    const result = buildSlug({ name: word, prefix: 'ns', id: 1, reserved: [] });
    assert.equal(result, 'ns-1', `保留字 ${word} 必须回退`);
    assertGenerated(result);
  }
});

test('C9 冲突时从 -2 起升序找空位', () => {
  const first = ensureUnique('demo', (slug) => slug === 'demo');
  const second = ensureUnique('demo', (slug) => slug === 'demo' || slug === 'demo-2');
  assert.equal(first, 'demo-2');
  assert.equal(second, 'demo-3');
  for (const result of [first, second]) assertGenerated(result);
});

test('C10 按 id 升序分配且 used 集合稳定递增', () => {
  const used = new Set();
  const assigned = [1, 2, 3].map((id) => {
    const slug = ensureUnique('demo', (candidate) => used.has(candidate));
    used.add(slug);
    return { id, slug };
  });
  assert.deepEqual(assigned, [
    { id: 1, slug: 'demo' },
    { id: 2, slug: 'demo-2' },
    { id: 3, slug: 'demo-3' },
  ]);
  for (const { slug } of assigned) assertGenerated(slug);
  // 同一输入与同一 used 集合得到确定性结果，不依赖时间或随机数。
  assert.equal(
    ensureUnique('demo', (candidate) => used.has(candidate)),
    'demo-4',
  );
});

test('C12 不同命名空间互不影响', () => {
  const usedA = new Set();
  const usedB = new Set(['demo']);
  const fromA = ensureUnique('demo', (slug) => usedA.has(slug));
  const fromB = ensureUnique('demo', (slug) => usedB.has(slug));
  const fromAAgain = ensureUnique('demo', (slug) => usedA.has(slug));
  assert.equal(fromA, 'demo');
  assert.equal(fromB, 'demo-2');
  assert.equal(fromAAgain, 'demo');
  for (const result of [fromA, fromB, fromAAgain]) assertGenerated(result);
});

test('ensureUnique：base 未被占用时原样返回', () => {
  const result = ensureUnique('demo', () => false);
  assert.equal(result, 'demo');
  assertGenerated(result);
});

test('ensureUnique：保留字 base 抛 TypeError（保留字检查独立于 isValidSlug）', () => {
  // 产品 AC：isValidSlug 对保留字返回 true；ensureUnique 仍必须拒绝保留字 base。
  assert.equal(isValidSlug('api'), true);
  assert.equal(isValidSlug('subdeck'), true);
  for (const base of ['api', 'subdeck', 'tvbox']) {
    assert.throws(
      () => ensureUnique(base, () => false),
      TypeError,
      `保留字 base 必须抛 TypeError: ${base}`,
    );
  }
  // favicon.ico 同时语法非法（含点号），抛 TypeError 与保留字规则无关。
  assert.equal(isValidSlug('favicon.ico'), false);
  assert.throws(() => ensureUnique('favicon.ico', () => false), TypeError);
});

test('ensureUnique 仍接受非保留字 base', () => {
  const result = ensureUnique('api-2', () => false);
  assert.equal(result, 'api-2');
  assertGenerated(result);
});

test('ensureUnique：默认 maxLength 为 56', () => {
  const base = 'a'.repeat(BASE_MAX_LENGTH);
  const result = ensureUnique(base, (slug) => slug === base);
  assert.equal(result, `${base}-2`);
  assert.equal(result.length, BASE_MAX_LENGTH + 2);
  assertGenerated(result);
});

test('ensureUnique：默认 maxLength=56 时 49–56 字符 base 合法', () => {
  for (const length of [49, 56]) {
    const base = 'a'.repeat(length);
    assert.equal(
      ensureUnique(base, () => false),
      base,
    );
    const conflicted = ensureUnique(base, (candidate) => candidate === base);
    assert.ok(conflicted.startsWith(base.slice(0, 54)));
    assert.ok(conflicted.endsWith('-2'));
    assert.ok(conflicted.length <= FINAL_MAX_LENGTH);
    assert.equal(isValidSlug(conflicted), true);
  }
});

test('ensureUnique：maxLength 下限 3 也能给出合法候选', () => {
  const result = ensureUnique('abc', (slug) => slug === 'abc', { maxLength: 3 });
  assert.equal(result, 'a-2');
  assertGenerated(result);
});

test('C14 冲突候选按 maxLength 截断后仍然合法', () => {
  const base = 'a'.repeat(BASE_MAX_LENGTH);
  // 注意：exists 恒为 true 时任何候选都被占用，必然走 C16 的冲突耗尽；
  // 这里只把 base 标记为已占用，用来验证 maxLength 截断与 "-2" 追加。
  const result = ensureUnique(base, (slug) => slug === base, { maxLength: 49 });
  assert.equal(result.length, 49);
  assert.ok(result.endsWith('-2'));
  assert.match(result, /^[a-z0-9]/);
  assert.match(result, /[a-z0-9]$/);
  assert.equal(isValidSlug(result), true);
});

test('allocateSlug：默认生成 <prefix>-<8 位小写 base36>', () => {
  const seen = new Set();
  for (let index = 0; index < 20; index += 1) {
    const slug = allocateSlug({ prefix: 'rules', exists: () => false });
    assert.match(slug, /^rules-[a-z0-9]{8}$/);
    assertGenerated(slug);
    assert.equal(isReservedSlug(slug), false);
    seen.add(slug);
  }
  assert.ok(seen.size > 1, '随机后缀不应恒定不变');
});

test('allocateSlug：注入 randomSuffix，冲突时重新生成', () => {
  const suffixes = ['7k2m9q1x', '3f8n2vqa', 'zzzzzzzz'];
  let index = 0;
  const randomSuffix = () => suffixes[index++];
  const used = new Set(['rules-7k2m9q1x']);
  assert.equal(
    allocateSlug({ prefix: 'rules', exists: (candidate) => used.has(candidate), randomSuffix }),
    'rules-3f8n2vqa',
  );
  assert.equal(index, 2);
});

test('allocateSlug：候选合法即返回，不追加 -2 数字后缀', () => {
  const slug = allocateSlug({ prefix: 'raw', exists: () => false, randomSuffix: () => 'abcd1234' });
  assert.equal(slug, 'raw-abcd1234');
  assert.doesNotMatch(slug, /-\d+$/);
});

test('allocateSlug：冲突耗尽抛 SLUG_COLLISION_EXHAUSTED，重试次数有上限', () => {
  let calls = 0;
  const randomSuffix = () => {
    calls += 1;
    return 'zzzzzzzz';
  };
  assert.throws(
    () => allocateSlug({ prefix: 'raw', exists: () => true, randomSuffix }),
    (error: Error & { code?: string }) => {
      assert.ok(error instanceof Error);
      assert.equal(error.code, 'SLUG_COLLISION_EXHAUSTED');
      return true;
    },
  );
  assert.equal(calls, 8);

  calls = 0;
  assert.throws(
    () => allocateSlug({ prefix: 'raw', exists: () => true, randomSuffix, attempts: 3 }),
    (error: Error & { code?: string }) => error.code === 'SLUG_COLLISION_EXHAUSTED',
  );
  assert.equal(calls, 3);
});

test('allocateSlug：结果只由 prefix + randomSuffix 决定，不再使用 name/id', () => {
  const slug = allocateSlug({
    name: '我的书源',
    id: 99,
    prefix: 'booksrc',
    exists: () => false,
    randomSuffix: () => 'abcdefgh',
  } as AllocateOptions);
  assert.equal(slug, 'booksrc-abcdefgh');
});

test('allocateSlug：maxLength 与参数校验', () => {
  const prefix = 'a'.repeat(24);
  assert.equal(
    allocateSlug({ prefix, maxLength: 33, exists: () => false, randomSuffix: () => 'abcdefgh' }),
    `${prefix}-abcdefgh`,
  );
  assert.throws(() => allocateSlug({ prefix, maxLength: 32, exists: () => false }), TypeError);
  assert.throws(() => allocateSlug({ prefix: 'Bad', exists: () => false }), TypeError);
  assert.throws(() => allocateSlug({ prefix: '', exists: () => false }), TypeError);
  assert.throws(
    () => Reflect.apply(allocateSlug, undefined, [{ prefix: 'raw', exists: null }]),
    TypeError,
  );
  assert.throws(
    () =>
      allocateSlug({
        prefix: 'raw',
        exists: () => false,
        randomSuffix: 'x' as string & (() => string),
      }),
    TypeError,
  );
  assert.throws(
    () => allocateSlug({ prefix: 'raw', exists: () => false, randomSuffix: () => 'ABCDEFGH' }),
    TypeError,
  );
  assert.throws(
    () => allocateSlug({ prefix: 'raw', exists: () => false, randomSuffix: () => 'abc' }),
    TypeError,
  );
  assert.throws(() => allocateSlug({ prefix: 'raw', exists: () => false, attempts: 0 }), TypeError);
  assert.throws(
    () => allocateSlug({ prefix: 'raw', exists: () => false, attempts: 1.5 }),
    TypeError,
  );
  assert.throws(
    () => allocateSlug({ prefix: 'raw', exists: () => false, maxLength: 2 }),
    TypeError,
  );
  assert.throws(
    () => allocateSlug({ prefix: 'raw', exists: () => false, maxLength: 57 }),
    TypeError,
  );
});

const RESOURCE_PREFIX_CASES: PrefixCase[] = [
  { label: '规则 replace', args: ['rules', 'replace'], expected: 'rules-replace' },
  { label: '规则 toc', args: ['rules', 'toc'], expected: 'rules-toc' },
  { label: '规则 proxy', args: ['rules', 'proxy'], expected: 'rules' },
  { label: '规则空子类型', args: ['rules', ''], expected: 'rules' },
  { label: '规则未知子类型回退 proxy', args: ['rules', 'unknown'], expected: 'rules' },
  { label: 'TVBox', args: ['tvbox_json', ''], expected: 'tvbox' },
  { label: 'Legado 书源', args: ['legado_book_source', ''], expected: 'booksrc' },
  { label: 'OPML', args: ['opml', ''], expected: 'opml' },
  { label: '原始内容', args: ['raw', ''], expected: 'raw' },
  { label: 'AI 模型', args: ['ai_model', ''], expected: 'ai' },
];

for (const { label, args, expected } of RESOURCE_PREFIX_CASES) {
  test(`resourceSlugPrefix：${label}`, () => {
    assert.equal(resourceSlugPrefix(...args), expected);
    assert.ok(SLUG_PREFIXES.includes(expected));
  });
}

test('resourceSlugPrefix：未知资源类型抛 TypeError', () => {
  assert.throws(() => resourceSlugPrefix('unknown', ''), TypeError);
  assert.throws(() => resourceSlugPrefix('', ''), TypeError);
  assert.throws(() => Reflect.apply(resourceSlugPrefix, undefined, [null, '']), TypeError);
});

const AGGREGATE_PREFIX_CASES: PrefixCase[] = [
  { label: '订阅聚合', args: ['substore', ''], expected: 'sub' },
  { label: '规则聚合 replace', args: ['rules', 'replace'], expected: 'rules-replace' },
  { label: '规则聚合 toc', args: ['rules', 'toc'], expected: 'rules-toc' },
  { label: '规则聚合 proxy', args: ['rules', ''], expected: 'rules' },
  { label: 'TVBox 聚合', args: ['tvbox', ''], expected: 'tvbox-agg' },
  { label: '书源聚合', args: ['book_source', ''], expected: 'booksrc-agg' },
  { label: '整包配置', args: ['profile', ''], expected: 'profile' },
  { label: 'AI 聚合', args: ['ai', ''], expected: 'cc' },
];

for (const { label, args, expected } of AGGREGATE_PREFIX_CASES) {
  test(`aggregateSlugPrefix：${label}`, () => {
    assert.equal(aggregateSlugPrefix(...args), expected);
    assert.ok(SLUG_PREFIXES.includes(expected));
  });
}

test('aggregateSlugPrefix：未知聚合类型抛 TypeError', () => {
  assert.throws(() => aggregateSlugPrefix('unknown', ''), TypeError);
  assert.throws(() => aggregateSlugPrefix('', ''), TypeError);
  assert.throws(() => Reflect.apply(aggregateSlugPrefix, undefined, [null, '']), TypeError);
});

test('planSlugAssignments：按 id 升序，keep/update 与 reason 正确', () => {
  const used = new Set<string>();
  const result = planSlugAssignments({
    rows: [
      { id: 3, name: 'Hello World', oldSlug: 'hello-world' },
      { id: 1, name: '我的书源', oldSlug: 'booksrc-1' },
      { id: 2, name: 'Hello World', oldSlug: 'other' },
    ],
    prefix: (row) => (row.id === 1 ? 'booksrc' : 'raw'),
    used,
  });
  assert.deepEqual(result.entries, [
    { id: 1, oldSlug: 'booksrc-1', newSlug: 'booksrc-1', action: 'keep', reason: 'fallback' },
    { id: 2, oldSlug: 'other', newSlug: 'hello-world', action: 'update', reason: 'name' },
    {
      id: 3,
      oldSlug: 'hello-world',
      newSlug: 'hello-world-2',
      action: 'update',
      reason: 'conflict',
    },
  ]);
  assert.equal(result.used, used);
  assert.deepEqual([...used], ['booksrc-1', 'hello-world', 'hello-world-2']);
});

test('planSlugAssignments：同名按 id 稳定分配 -2/-3，oldSlug 相同则 keep', () => {
  const rows = [
    { id: 2, name: 'Same', oldSlug: 'same-2' },
    { id: 1, name: 'Same', oldSlug: 'same' },
    { id: 3, name: 'Same', oldSlug: 'same' },
  ];
  const { entries } = planSlugAssignments({ rows, prefix: 'raw' });
  assert.deepEqual(
    entries.map((entry) => entry.id),
    [1, 2, 3],
  );
  assert.deepEqual(
    entries.map((entry) => entry.newSlug),
    ['same', 'same-2', 'same-3'],
  );
  assert.deepEqual(
    entries.map((entry) => entry.action),
    ['keep', 'keep', 'update'],
  );
  assert.deepEqual(
    entries.map((entry) => entry.reason),
    ['name', 'conflict', 'conflict'],
  );
});

test('planSlugAssignments：预置 used 生效，共用命名空间连续递增', () => {
  const used = new Set(['hello-world', 'hello-world-2']);
  const first = planSlugAssignments({
    rows: [{ id: 1, name: 'Hello World', oldSlug: '' }],
    prefix: 'raw',
    used,
  });
  assert.equal(first.entries[0].newSlug, 'hello-world-3');
  assert.equal(first.entries[0].reason, 'conflict');

  const second = planSlugAssignments({
    rows: [
      { id: 1, name: 'Hello World', oldSlug: '' },
      { id: 2, name: 'Hello World', oldSlug: '' },
    ],
    prefix: 'raw',
    used: first.used,
  });
  assert.deepEqual(
    second.entries.map((entry) => entry.newSlug),
    ['hello-world-4', 'hello-world-5'],
  );
});

test('planSlugAssignments：maxLength 与回退名称都受限', () => {
  const result = planSlugAssignments({
    rows: [
      { id: 1, name: 'a'.repeat(40), oldSlug: '' },
      { id: 2, name: 'a'.repeat(40), oldSlug: '' },
      { id: 3, name: '中文', oldSlug: '' },
    ],
    prefix: 'src',
    maxLength: 24,
  });
  assert.equal(result.entries[0].newSlug, 'a'.repeat(24));
  assert.equal(result.entries[1].newSlug, `${'a'.repeat(22)}-2`);
  assert.equal(result.entries[2].newSlug, 'src-3');
  for (const entry of result.entries) {
    assert.equal(isValidSlug(entry.newSlug, 24), true);
    assert.ok(entry.newSlug.length <= 24);
  }
});

test('planSlugAssignments：纯函数，重复调用结果一致且不改入参', () => {
  const rows = [
    { id: 2, name: 'Hello World', oldSlug: 'old-b' },
    { id: 1, name: '我的书源', oldSlug: 'old-a' },
  ];
  const snapshot = JSON.stringify(rows);
  const first = planSlugAssignments({ rows, prefix: 'raw' });
  const second = planSlugAssignments({ rows: [...rows].reverse(), prefix: 'raw' });
  assert.deepEqual(first.entries, second.entries);
  assert.deepEqual(first.entries, [
    { id: 1, oldSlug: 'old-a', newSlug: 'raw-1', action: 'update', reason: 'fallback' },
    { id: 2, oldSlug: 'old-b', newSlug: 'hello-world', action: 'update', reason: 'name' },
  ]);
  assert.equal(JSON.stringify(rows), snapshot);
});

test('planSlugAssignments：参数错误抛 TypeError', () => {
  assert.throws(() => planSlugAssignments(), TypeError);
  assert.throws(
    () => planSlugAssignments({ rows: 'x' as string & PlanRow[], prefix: 'raw' }),
    TypeError,
  );
  assert.throws(() => planSlugAssignments({ rows: [], prefix: 42 as number & string }), TypeError);
  assert.throws(() => planSlugAssignments({ rows: [], prefix: 'Bad' }), TypeError);
  assert.throws(
    () => planSlugAssignments({ rows: [], prefix: 'raw', used: [] as [] & Set<string> }),
    TypeError,
  );
  assert.throws(
    () => planSlugAssignments({ rows: [{ id: 0, name: 'x' }], prefix: 'raw' }),
    TypeError,
  );
  assert.throws(() => planSlugAssignments({ rows: [], prefix: 'raw', maxLength: 57 }), TypeError);
});

const VALIDITY_CASES = [
  { label: '单字母', slug: 'a', expected: true },
  { label: '56 个 a', slug: 'a'.repeat(FINAL_MAX_LENGTH), expected: true },
  { label: '57 个 a 超长', slug: 'a'.repeat(FINAL_MAX_LENGTH + 1), expected: false },
  { label: '大写字母不允许', slug: 'A', expected: false },
  { label: '前导连字符不允许', slug: '-a', expected: false },
  { label: '尾部连字符不允许', slug: 'a-', expected: false },
  { label: '下划线不允许', slug: 'a_b', expected: false },
  { label: '空串', slug: '', expected: false },
  { label: '连续连字符允许', slug: 'a--b', expected: true },
  // 产品 AC：保留字语法合法，isValidSlug 返回 true。
  { label: '保留字 api 语法合法', slug: 'api', expected: true },
  { label: '保留字 subdeck 语法合法', slug: 'subdeck', expected: true },
  { label: '纯数字允许', slug: '42', expected: true },
  { label: '空格不允许', slug: 'a b', expected: false },
];

for (const { label, slug, expected } of VALIDITY_CASES) {
  test(`isValidSlug：${label}`, () => {
    assert.equal(isValidSlug(slug), expected);
  });
}

test('isValidSlug：maxLength 参数支持 3–56', () => {
  assert.equal(isValidSlug('a'.repeat(24), 24), true);
  assert.equal(isValidSlug('a'.repeat(25), 24), false);
  assert.equal(isValidSlug('a-2', 3), true);
  assert.equal(isValidSlug('ab', 3), true);
  assert.throws(() => isValidSlug('a', 2), TypeError);
  assert.throws(() => isValidSlug('a', 57), TypeError);
  assert.throws(() => isValidSlug('a', 24.5), TypeError);
});

test('产品 AC：isValidSlug 只看语法，语法合法的保留字全部返回 true', () => {
  assert.ok(SYNTACTIC_RESERVED_SLUGS.length > 0);
  for (const word of SYNTACTIC_RESERVED_SLUGS) {
    assert.equal(isValidSlug(word), true, `保留字仍是语法合法 slug: ${word}`);
  }
  // favicon.ico 语法本身非法（含点号），与保留字无关，仍为 false。
  assert.equal(isValidSlug('favicon.ico'), false);
  // 非保留字不受影响。
  assert.equal(isValidSlug('api-2'), true);
  assert.equal(isValidSlug('apix'), true);
});

test('isValidSlug：非字符串一律 false', () => {
  const values = [null, undefined, 42, {}, [], true, Symbol('slug')];
  for (const value of values) {
    assert.equal(isValidSlug(value), false);
  }
});

test('C15 需要回退但缺少或传错参数时抛 TypeError', () => {
  assert.throws(() => buildSlug({ name: '中文' }), TypeError);
  assert.throws(() => ensureUnique('Bad', () => false), TypeError);
  assert.throws(() => Reflect.apply(ensureUnique, undefined, ['ok', null]), TypeError);
});

const INVALID_BUILD_OPTIONS = [
  { label: 'options 为 null', options: null },
  { label: 'options 为 undefined', options: undefined },
  { label: 'prefix 含大写', options: { name: '中文', prefix: 'Bad', id: 1 } },
  { label: 'prefix 为空串', options: { name: '中文', prefix: '', id: 1 } },
  { label: 'prefix 首尾带连字符', options: { name: '中文', prefix: '-ok-', id: 1 } },
  { label: 'id 为 0', options: { name: '中文', prefix: 'ok', id: 0 } },
  { label: 'id 为负数', options: { name: '中文', prefix: 'ok', id: -1 } },
  { label: 'id 为小数', options: { name: '中文', prefix: 'ok', id: 1.5 } },
  { label: 'id 为字符串', options: { name: '中文', prefix: 'ok', id: '1' as string & number } },
  { label: '回退结果超过 56 字符', options: { name: '中文', prefix: 'a'.repeat(56), id: 1 } },
  {
    label: 'reserved 为字符串',
    options: { name: '中文', prefix: 'ok', id: 1, reserved: 'api' as string & readonly string[] },
  },
  { label: 'reserved 为 null', options: { name: '中文', prefix: 'ok', id: 1, reserved: null } },
  {
    label: 'reserved 为普通对象',
    options: {
      name: '中文',
      prefix: 'ok',
      id: 1,
      reserved: {} as object & (readonly string[] | Set<string>),
    },
  },
];

for (const { label, options } of INVALID_BUILD_OPTIONS) {
  test(`buildSlug 参数错误：${label}`, () => {
    assert.throws(() => Reflect.apply(buildSlug, undefined, [options]), TypeError);
  });
}

const INVALID_ENSURE_CALLS = [
  { label: 'base 含大写', call: () => ensureUnique('Bad', () => false) },
  { label: 'base 为空串', call: () => ensureUnique('', () => false) },
  { label: 'base 非字符串', call: () => ensureUnique(42 as number & string, () => false) },
  { label: 'base 超过 56 字符', call: () => ensureUnique('a'.repeat(57), () => false) },
  { label: 'exists 为 null', call: () => Reflect.apply(ensureUnique, undefined, ['ok', null]) },
  {
    label: 'exists 为字符串',
    call: () => ensureUnique('ok', 'nope' as string & (() => boolean)),
  },
  { label: 'maxLength 小于 3', call: () => ensureUnique('ok', () => false, { maxLength: 2 }) },
  { label: 'maxLength 大于 56', call: () => ensureUnique('ok', () => false, { maxLength: 57 }) },
  { label: 'maxLength 非整数', call: () => ensureUnique('ok', () => false, { maxLength: 3.5 }) },
  {
    label: 'maxLength 非数字',
    call: () => ensureUnique('ok', () => false, { maxLength: '49' as string & number }),
  },
  {
    label: 'options 为 null',
    call: () => Reflect.apply(ensureUnique, undefined, ['ok', () => false, null]),
  },
];

for (const { label, call } of INVALID_ENSURE_CALLS) {
  test(`ensureUnique 参数错误：${label}`, () => {
    assert.throws(call, TypeError);
  });
}

test('C16 冲突耗尽抛出 SLUG_COLLISION_EXHAUSTED', () => {
  let calls = 0;
  assert.throws(
    () =>
      ensureUnique('demo', () => {
        calls += 1;
        return true;
      }),
    (error: Error & { code?: string }) => {
      assert.ok(error instanceof Error);
      assert.equal(error.code, 'SLUG_COLLISION_EXHAUSTED');
      return true;
    },
  );
  // base 一次 + 998 个候选（-2 … -999），证明搜索有明确上限且不会死循环。
  assert.equal(calls, 999, `冲突搜索次数应为 999: ${calls}`);
});

test('L-1 冲突后缀上限为 -999，不再尝试 -1000', () => {
  const seen: string[] = [];
  const result = ensureUnique('demo', (candidate) => {
    seen.push(candidate);
    return candidate !== 'demo-999';
  });
  assert.equal(result, 'demo-999');
  assert.equal(seen.includes('demo-1000'), false);
  assert.equal(seen.at(-1), 'demo-999');
  assert.equal(seen.length, 999);
});

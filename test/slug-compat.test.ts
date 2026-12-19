import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  RESERVED_SLUGS,
  SLUG_PREFIXES,
  allocateSlug,
  buildSlug,
  ensureUnique,
  isReservedSlug,
  isValidSlug,
  planSlugAssignments,
  slugifyName,
} from '../src/shared/slug.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SLUG_SOURCE = path.join(ROOT, 'src', 'shared', 'slug.ts');
const SEED_FIXTURE = path.join(ROOT, 'test', 'fixtures', '2.10.2', 'seed.ts');

const EXPECTED_RESERVED = [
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
const EXPECTED_PREFIXES = [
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
  'file',
];

const SLUGIFY_CASES: Array<[unknown, string]> = [
  ['我的书源', ''],
  ['🏴‍☠️', ''],
  ['🐱', ''],
  ['猫Cat', 'cat'],
  ['你好Hello', 'hello'],
  ['Café 规则', 'cafe'],
  ['straße', 'stra-e'],
  ['ß', ''],
  ['é', 'e'],
  ['é', 'e'],
  ['a___b!!!c', 'a-b-c'],
  ['a  b__c', 'a-b-c'],
  ['--Hello--World--', 'hello-world'],
  ['１２３', '123'],
  ['ＡＢＣ', 'abc'],
  ['ﬁle', 'file'],
  ['İ', 'i'],
  ['a\u0000b', 'a-b'],
  ['a\nb', 'a-b'],
  ['​', ''],
  ['---', ''],
  [null, ''],
  [undefined, ''],
  ['', ''],
  [42, '42'],
  ['规则 42', '42'],
  ['Subdeck', 'subdeck'],
];

function assertGenerated(value: string, maxLength = 56) {
  assert.equal(typeof value, 'string');
  assert.notEqual(value, '');
  assert.equal(isValidSlug(value, maxLength), true, `生成结果不是合法 slug：${value}`);
  assert.ok(value.length <= maxLength, `生成结果超过 ${maxLength}：${value}`);
}

function expectSlugError(fn: () => unknown): Error & { code?: string } {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof Error, `期望 Error，实际：${String(error)}`);
    return error as Error & { code?: string };
  }
  return assert.fail('期望抛出错误');
}

function assertAllTypeError(calls: Array<() => unknown>) {
  for (const call of calls) assert.throws(call, TypeError);
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

test('slugifyName：CJK/emoji/组合音标/标点/下划线/全角/空白表驱动', () => {
  for (const [input, expected] of SLUGIFY_CASES) {
    const result = slugifyName(input);
    assert.equal(result, expected, JSON.stringify(input));
    assert.equal(slugifyName(input), result, '同输入必须确定性');
    if (expected !== '') assertGenerated(result);
  }
});

test('slugifyName：超长截断、尾部连字符与 maxLength 3–56 边界', () => {
  const long = 'a'.repeat(60);
  assert.equal(slugifyName(long), 'a'.repeat(48));
  assert.equal(slugifyName(long, 24), 'a'.repeat(24));
  assert.equal(slugifyName(long, 56), 'a'.repeat(56));
  assert.equal(slugifyName('abcd', 3), 'abc');
  assert.equal(slugifyName('ab-cd', 3), 'ab');
  assert.equal(slugifyName('abc-def', 3), 'abc');
  assert.equal(slugifyName('😀😀😀😀', 3), '');
  assert.equal(slugifyName(`${'a'.repeat(47)} b`), 'a'.repeat(47));
  assert.equal(slugifyName(`${'a'.repeat(48)}.b`), 'a'.repeat(48));
  assert.equal(slugifyName(`${'a'.repeat(55)} b`, 56), 'a'.repeat(55));
  assert.equal(slugifyName(long, undefined), 'a'.repeat(48));
  for (const bad of [2, 57, 0, -1, 3.5, '3', null, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => slugifyName('abc', bad as number), TypeError, JSON.stringify(bad));
  }
  for (const ok of [3, 24, 56]) {
    const value = slugifyName('Hello World Example Name', ok);
    assert.ok(value.length <= ok);
    assertGenerated(value, ok);
  }
});

test('RESERVED_SLUGS 14 项与 SLUG_PREFIXES 17 项冻结、顺序稳定', () => {
  assert.equal(Object.isFrozen(RESERVED_SLUGS), true);
  assert.equal(Object.isFrozen(SLUG_PREFIXES), true);
  assert.equal(RESERVED_SLUGS.length, 14);
  assert.equal(SLUG_PREFIXES.length, 17);
  assert.deepEqual([...RESERVED_SLUGS], EXPECTED_RESERVED);
  assert.deepEqual([...SLUG_PREFIXES], EXPECTED_PREFIXES);
  for (const word of EXPECTED_RESERVED) {
    assert.equal(isReservedSlug(word), true, word);
  }
  for (const value of ['', 'api-2', 'API', 'Subdeck', 'favicon', null, undefined, 42, {}, []]) {
    assert.equal(isReservedSlug(value), false, String(value));
  }
});

test('buildSlug：保留字 14 项避让与自定义 reserved 并集（空数组/Set 不能绕过）', () => {
  for (const word of RESERVED_SLUGS) {
    if (word === 'favicon.ico') {
      assert.equal(slugifyName(word), 'favicon-ico');
      assert.equal(buildSlug({ name: word, prefix: 'ns', id: 1 }), 'favicon-ico');
      continue;
    }
    const result = buildSlug({ name: word, prefix: 'ns', id: 1 });
    assert.equal(result, 'ns-1', word);
    assertGenerated(result);
  }
  for (const reserved of [undefined, [], new Set<string>()]) {
    assert.equal(buildSlug({ name: 'api', prefix: 'x', id: 1, reserved }), 'x-1');
    assert.equal(buildSlug({ name: 'subdeck', prefix: 'x', id: 1, reserved }), 'x-1');
  }
  assert.equal(buildSlug({ name: 'custom', prefix: 'x', id: 1 }), 'custom');
  assert.equal(buildSlug({ name: 'custom', prefix: 'x', id: 1, reserved: ['custom'] }), 'x-1');
  assert.equal(
    buildSlug({ name: 'custom', prefix: 'x', id: 1, reserved: new Set(['custom']) }),
    'x-1',
  );
  assert.equal(buildSlug({ name: 'api', prefix: 'x', id: 1, reserved: ['custom'] }), 'x-1');
  const arrayReserved = ['y'];
  const setReserved = new Set(['z']);
  buildSlug({ name: 'y', prefix: 'x', id: 1, reserved: arrayReserved });
  buildSlug({ name: 'z', prefix: 'x', id: 1, reserved: setReserved });
  assert.deepEqual(arrayReserved, ['y']);
  assert.deepEqual([...setReserved], ['z']);
});

test('buildSlug：回退 prefix-id、maxLength 与非法参数', () => {
  assert.equal(buildSlug({ name: '我的书源', prefix: 'booksrc', id: 3 }), 'booksrc-3');
  assert.equal(buildSlug({ name: null, prefix: 'booksrc', id: 9 }), 'booksrc-9');
  assert.equal(buildSlug({ name: undefined, prefix: 'booksrc', id: 10 }), 'booksrc-10');
  assert.equal(buildSlug({ name: '', prefix: 'raw', id: 42 }), 'raw-42');
  assert.equal(buildSlug({ name: '中文', prefix: 'a-b', id: 9, maxLength: 5 }), 'a-b-9');
  assert.equal(
    buildSlug({ name: 'Hello World Long Name', prefix: 'x', id: 1, maxLength: 3 }),
    'hel',
  );
  assert.equal(buildSlug({ name: 'a'.repeat(60), prefix: 'src', id: 1, maxLength: 24 }).length, 24);
  assertGenerated(buildSlug({ name: '中文', prefix: 'src', id: 1, maxLength: 24 }), 24);
  assert.equal(buildSlug({ name: 'Hello World', prefix: 'u', id: 2 }), 'hello-world');
  const calls = [
    () => Reflect.apply(buildSlug, undefined, [null]),
    () => Reflect.apply(buildSlug, undefined, [undefined]),
    () => buildSlug({ name: '中文' }),
    () => buildSlug({ name: '中文', prefix: 'Bad', id: 1 }),
    () => buildSlug({ name: '中文', prefix: '', id: 1 }),
    () => buildSlug({ name: '中文', prefix: '-ok-', id: 1 }),
    () => buildSlug({ name: '中文', prefix: 'ok', id: 0 }),
    () => buildSlug({ name: '中文', prefix: 'ok', id: -1 }),
    () => buildSlug({ name: '中文', prefix: 'ok', id: 1.5 }),
    () => buildSlug({ name: '中文', prefix: 'a'.repeat(56), id: 1 }),
    () => buildSlug({ name: '中文', prefix: 'ok', id: 1, maxLength: 2 }),
    () => buildSlug({ name: '中文', prefix: 'ok', id: 1, maxLength: 57 }),
    () => buildSlug({ name: '中文', prefix: 'ok', id: 1, maxLength: 3.5 }),
    () => buildSlug({ name: '可用', prefix: 'ok', id: 1, reserved: 'api' as unknown as string[] }),
    () => buildSlug({ name: '可用', prefix: 'ok', id: 1, reserved: null as unknown as string[] }),
  ];
  assertAllTypeError(calls);
  assert.equal(
    buildSlug({ name: '中文', prefix: 'raw', id: 1 }),
    buildSlug({ name: '中文', prefix: 'raw', id: 1 }),
  );
});

test('ensureUnique：-2 起升序、-999 边界与耗尽错误码', () => {
  let calls = 0;
  assert.equal(
    ensureUnique('demo', (candidate) => {
      calls += 1;
      return candidate === 'demo';
    }),
    'demo-2',
  );
  assert.equal(calls, 2);
  const used = new Set(['demo', 'demo-2']);
  assert.equal(
    ensureUnique('demo', (candidate) => used.has(candidate)),
    'demo-3',
  );
  const seen: string[] = [];
  let boundaryCalls = 0;
  const boundary = ensureUnique('demo', (candidate) => {
    boundaryCalls += 1;
    seen.push(candidate);
    return candidate !== 'demo-999';
  });
  assert.equal(boundary, 'demo-999');
  assert.equal(boundaryCalls, 999);
  assert.equal(seen.length, 999);
  assert.equal(seen[0], 'demo');
  assert.equal(seen[998], 'demo-999');
  assert.equal(seen.includes('demo-1000'), false);
  let exhaustCalls = 0;
  const exhausted = expectSlugError(() =>
    ensureUnique('demo', () => {
      exhaustCalls += 1;
      return true;
    }),
  );
  assert.equal(exhausted.code, 'SLUG_COLLISION_EXHAUSTED');
  assert.equal(exhausted.message.includes('demo'), true);
  assert.equal(exhaustCalls, 999);
});

test('ensureUnique：命名空间、确定性、纯函数与参数校验', () => {
  const usedA = new Set(['demo']);
  const usedB = new Set<string>();
  const existsA = (candidate: string) => usedA.has(candidate);
  const calls: string[] = [];
  const tracked = (candidate: string) => {
    calls.push(candidate);
    return usedA.has(candidate);
  };
  assert.equal(ensureUnique('demo', existsA), 'demo-2');
  assert.equal(ensureUnique('demo', tracked), 'demo-2');
  assert.deepEqual(calls, ['demo', 'demo-2']);
  assert.deepEqual([...usedA], ['demo']);
  assert.equal(
    ensureUnique('demo', (candidate) => usedB.has(candidate)),
    'demo',
  );
  const options = { maxLength: 49 };
  const base = 'a'.repeat(48);
  const truncated = ensureUnique(base, (candidate) => candidate === base, options);
  assert.equal(truncated.length, 49);
  assert.ok(truncated.endsWith('-2'));
  assert.equal(isValidSlug(truncated, 49), true);
  assert.deepEqual(options, { maxLength: 49 });
  assert.equal(isValidSlug('api'), true);
  assert.equal(
    ensureUnique('abc', (candidate) => candidate === 'abc', { maxLength: 3 }),
    'a-2',
  );
});

test('ensureUnique：保留字 base 与非法参数抛 TypeError', () => {
  const calls: Array<() => unknown> = [
    () => ensureUnique('api', () => false),
    () => ensureUnique('subdeck', () => false),
    () => ensureUnique('tvbox', () => false),
    () => ensureUnique('favicon.ico', () => false),
    () => ensureUnique('Bad', () => false),
    () => ensureUnique('', () => false),
    () => ensureUnique(42 as unknown as string, () => false),
    () => ensureUnique('a'.repeat(57), () => false),
    () => ensureUnique('ok', null as unknown as (candidate: string) => boolean),
    () => ensureUnique('ok', 'nope' as unknown as (candidate: string) => boolean),
    () => ensureUnique('ok', () => false, { maxLength: 2 }),
    () => ensureUnique('ok', () => false, { maxLength: 57 }),
    () => ensureUnique('ok', () => false, { maxLength: 3.5 }),
    () => ensureUnique('ok', () => false, { maxLength: '49' as unknown as number }),
    () => Reflect.apply(ensureUnique, undefined, ['ok', () => false, null]),
  ];
  assertAllTypeError(calls);
  assert.equal(
    ensureUnique('api-2', () => false),
    'api-2',
  );
});

test('allocateSlug：默认形状、注入重试、耗尽上限与无效后缀', () => {
  const seen = new Set<string>();
  for (let index = 0; index < 20; index += 1) {
    const slug = allocateSlug({ prefix: 'rules', exists: () => false });
    assert.match(slug, /^rules-[a-z0-9]{8}$/);
    assertGenerated(slug);
    assert.equal(isReservedSlug(slug), false);
    seen.add(slug);
  }
  assert.ok(seen.size > 1);
  const suffixes = ['7k2m9q1x', '3f8n2vqa', 'zzzzzzzz'];
  let cursor = 0;
  const used = new Set(['rules-7k2m9q1x']);
  const injected = allocateSlug({
    prefix: 'rules',
    exists: (candidate) => used.has(candidate),
    randomSuffix: () => suffixes[cursor++],
  });
  assert.equal(injected, 'rules-3f8n2vqa');
  assert.equal(cursor, 2);
  let calls = 0;
  const exhausted = expectSlugError(() =>
    allocateSlug({
      prefix: 'raw',
      exists: () => true,
      randomSuffix: () => {
        calls += 1;
        return 'zzzzzzzz';
      },
    }),
  );
  assert.equal(exhausted.code, 'SLUG_COLLISION_EXHAUSTED');
  assert.equal(calls, 8);
  assert.ok(exhausted.message.includes('raw'));
  let limitedCalls = 0;
  const limited = expectSlugError(() =>
    allocateSlug({
      prefix: 'raw',
      exists: () => true,
      attempts: 3,
      randomSuffix: () => {
        limitedCalls += 1;
        return 'zzzzzzzz';
      },
    }),
  );
  assert.equal(limited.code, 'SLUG_COLLISION_EXHAUSTED');
  assert.equal(limitedCalls, 3);
  assert.equal(
    allocateSlug({ prefix: 'raw', exists: () => false, randomSuffix: () => 'abcdefgh' }),
    'raw-abcdefgh',
  );
  assert.equal(
    allocateSlug({ prefix: 'raw', exists: () => false, randomSuffix: () => '00000000' }),
    'raw-00000000',
  );
});

test('allocateSlug：非法 randomSuffix 与 maxLength 下限', () => {
  for (const suffix of ['ABCDEFGH', 'abc-defg', '', 'abcdefgh0', 'abcdefg-', 'abcdefg']) {
    assert.throws(
      () => allocateSlug({ prefix: 'raw', exists: () => false, randomSuffix: () => suffix }),
      TypeError,
      JSON.stringify(suffix),
    );
  }
  assert.throws(
    () =>
      Reflect.apply(allocateSlug, undefined, [
        { prefix: 'raw', exists: () => false, randomSuffix: () => null },
      ]),
    TypeError,
  );
  assert.throws(
    () =>
      Reflect.apply(allocateSlug, undefined, [
        { prefix: 'raw', exists: () => false, randomSuffix: 42 },
      ]),
    TypeError,
  );
  assert.throws(
    () => allocateSlug({ prefix: 'raw', maxLength: 11, exists: () => false }),
    /需要至少 12 字符的 maxLength/,
  );
  assert.equal(
    allocateSlug({
      prefix: 'raw',
      maxLength: 12,
      exists: () => false,
      randomSuffix: () => '00000000',
    }),
    'raw-00000000',
  );
  assert.throws(
    () => allocateSlug({ prefix: 'abcd', maxLength: 12, exists: () => false }),
    TypeError,
  );
});

test('allocateSlug：非法 prefix/attempts/exists 参数', () => {
  const calls: Array<() => unknown> = [
    () => Reflect.apply(allocateSlug, undefined, []),
    () => allocateSlug({ prefix: 'Bad', exists: () => false }),
    () => allocateSlug({ prefix: '', exists: () => false }),
    () => allocateSlug({ prefix: '-a', exists: () => false }),
    () => allocateSlug({ prefix: 'a-', exists: () => false }),
    () => allocateSlug({ prefix: 'a--b', exists: () => false }),
    () => allocateSlug({ prefix: 'a.b', exists: () => false }),
    () => allocateSlug({ prefix: 'a_b', exists: () => false }),
    () => allocateSlug({ prefix: 'a b', exists: () => false }),
    () =>
      allocateSlug({ prefix: 'raw', exists: null as unknown as (candidate: string) => boolean }),
    () => allocateSlug({ prefix: 'raw', exists: () => false, attempts: 0 }),
    () => allocateSlug({ prefix: 'raw', exists: () => false, attempts: 1.5 }),
    () => allocateSlug({ prefix: 'raw', exists: () => false, attempts: '3' as unknown as number }),
    () => allocateSlug({ prefix: 'raw', exists: () => false, maxLength: 2 }),
    () => allocateSlug({ prefix: 'raw', exists: () => false, maxLength: 57 }),
  ];
  assertAllTypeError(calls);
  assert.equal(
    allocateSlug({ prefix: 'a-b', exists: () => false, randomSuffix: () => 'abcdefgh' }),
    'a-b-abcdefgh',
  );
  assert.equal(
    allocateSlug({ prefix: '9', exists: () => false, randomSuffix: () => 'abcdefgh' }),
    '9-abcdefgh',
  );
});

test('planSlugAssignments：按 id 升序、keep/update/reason、used 原地追加与不改 rows', () => {
  const used = new Set(['hello-world']);
  const rows = [
    { id: 3, name: 'Hello World', oldSlug: 'hello-world-2' },
    { id: 1, name: '我的书源', oldSlug: 'raw-1' },
    { id: 4, name: 'Custom Name', oldSlug: 'custom-name' },
    { id: 2, name: 'Hello World', oldSlug: 'hello-world-2' },
  ];
  const snapshot = JSON.stringify(rows);
  const result = planSlugAssignments({
    rows,
    prefix: (row) => (row.id === 1 ? 'raw' : 'booksrc'),
    used,
  });
  assert.equal(result.used, used);
  assert.deepEqual(result.entries, [
    { id: 1, oldSlug: 'raw-1', newSlug: 'raw-1', action: 'keep', reason: 'fallback' },
    {
      id: 2,
      oldSlug: 'hello-world-2',
      newSlug: 'hello-world-2',
      action: 'keep',
      reason: 'conflict',
    },
    {
      id: 3,
      oldSlug: 'hello-world-2',
      newSlug: 'hello-world-3',
      action: 'update',
      reason: 'conflict',
    },
    { id: 4, oldSlug: 'custom-name', newSlug: 'custom-name', action: 'keep', reason: 'name' },
  ]);
  assert.deepEqual(
    [...used],
    ['hello-world', 'raw-1', 'hello-world-2', 'hello-world-3', 'custom-name'],
  );
  assert.equal(JSON.stringify(rows), snapshot);
  const reversed = planSlugAssignments({ rows: [...rows].reverse(), prefix: 'booksrc' });
  const forward = planSlugAssignments({ rows: [...rows].reverse().reverse(), prefix: 'booksrc' });
  assert.deepEqual(reversed.entries, forward.entries);
});

test('planSlugAssignments：重复名/缺失 oldSlug/保留字回退/参数错误', () => {
  const rows = [
    { id: 2, name: 'Same', oldSlug: 'same-2' },
    { id: 1, name: 'Same' },
    { id: 3, name: 'api', oldSlug: 'api' },
  ];
  const { entries } = planSlugAssignments({ rows, prefix: 'raw' });
  assert.deepEqual(
    entries.map((entry) => entry.id),
    [1, 2, 3],
  );
  assert.deepEqual(
    entries.map((entry) => entry.newSlug),
    ['same', 'same-2', 'raw-3'],
  );
  assert.deepEqual(
    entries.map((entry) => entry.action),
    ['update', 'keep', 'update'],
  );
  assert.deepEqual(
    entries.map((entry) => entry.reason),
    ['name', 'conflict', 'fallback'],
  );
  const calls: Array<() => unknown> = [
    () => planSlugAssignments(),
    () => planSlugAssignments({ rows: 'x' as unknown as Array<{ id: number }>, prefix: 'raw' }),
    () => planSlugAssignments({ rows: [], prefix: 42 as unknown as string }),
    () => planSlugAssignments({ rows: [], prefix: 'Bad' }),
    () => planSlugAssignments({ rows: [], prefix: 'raw', used: [] as unknown as Set<string> }),
    () => planSlugAssignments({ rows: [{ id: 0, name: 'x' }], prefix: 'raw' }),
    () => planSlugAssignments({ rows: [], prefix: 'raw', maxLength: 57 }),
  ];
  assertAllTypeError(calls);
});

test('planSlugAssignments：maxLength 截断与既有公开 slug 夹具不改写', () => {
  const result = planSlugAssignments({
    rows: [
      { id: 1, name: 'a'.repeat(40), oldSlug: '' },
      { id: 2, name: 'a'.repeat(40), oldSlug: '' },
      { id: 3, name: '中文', oldSlug: 'src-3' },
    ],
    prefix: 'src',
    maxLength: 24,
  });
  assert.deepEqual(
    result.entries.map((entry) => entry.newSlug),
    ['a'.repeat(24), `${'a'.repeat(22)}-2`, 'src-3'],
  );
  assert.deepEqual(
    result.entries.map((entry) => entry.action),
    ['update', 'update', 'keep'],
  );
  assert.deepEqual(
    result.entries.map((entry) => entry.reason),
    ['name', 'conflict', 'fallback'],
  );
  for (const entry of result.entries) assert.equal(isValidSlug(entry.newSlug, 24), true);
  const seed = fs.readFileSync(SEED_FIXTURE, 'utf8');
  const fixtureSlugs = [...seed.matchAll(/slug:\s*'([^']+)'/g)].map((match) => match[1]);
  assert.ok(fixtureSlugs.length > 0);
  for (const slug of [
    'fixture-rules',
    'fixture-ai',
    'fixture-aggregate',
    'fixture-mcp',
    'fixture-member',
  ]) {
    assert.ok(fixtureSlugs.includes(slug), `夹具公开 slug 缺失：${slug}`);
    assert.equal(isValidSlug(slug), true, slug);
  }
  for (const slug of fixtureSlugs) assert.equal(isValidSlug(slug), true, slug);
  const keep = planSlugAssignments({
    rows: [{ id: 1, name: 'Hello World', oldSlug: 'hello-world' }],
    prefix: 'raw',
  });
  assert.deepEqual(keep.entries, [
    { id: 1, oldSlug: 'hello-world', newSlug: 'hello-world', action: 'keep', reason: 'name' },
  ]);
});

test('slug 源码静态边界：crypto.randomInt、无 Math.random/Date/eval/new Function', () => {
  const source = stripComments(fs.readFileSync(SLUG_SOURCE, 'utf8'));
  assert.equal(/\bMath\.random\s*\(/.test(source), false, '不得使用 Math.random');
  assert.equal(/\bDate\.now\b|\bnew\s+Date\b/.test(source), false, '不得使用时间戳');
  assert.ok(source.includes("import { randomInt } from 'node:crypto'"), '随机源应为 node:crypto');
  assert.ok(source.includes('randomInt('), '必须使用 randomInt');
  assert.equal(/\beval\s*\(|\bnew\s+Function\b|node:vm|['"]vm['"]/.test(source), false);
  assert.equal(/\bprocess\.env\b|\bconsole\./.test(source), false);
  assert.equal(/\bimport\s*\(/.test(source), false);
  const specifiers = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual(specifiers, ['node:crypto']);
});

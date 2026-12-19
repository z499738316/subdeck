import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import type { JsonPathSegment } from '../src/modules/monitor-services/assertions.js';
import {
  DANGEROUS_KEYS,
  MAX_ASSERTIONS_BYTES,
  MAX_BODY_BYTES,
  MAX_HEADER_NAME_CHARS,
  MAX_HEADER_VALUE_CHARS,
  MAX_JSON_PATH_CHARS,
  MAX_JSON_SEGMENTS,
  MAX_KEYWORD_CHARS,
  MAX_RESPONSE_THRESHOLD_MS,
  MIN_RESPONSE_THRESHOLD_MS,
  evaluateBodyAssertions,
  evaluateHeaderAssertion,
  lookupJsonPath,
  parseJsonPath,
  validateAssertions,
} from '../src/modules/monitor-services/assertions.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ASSERTIONS_SOURCE = path.join(ROOT, 'src', 'modules', 'monitor-services', 'assertions.ts');

function keysPath(count: number): string {
  return Array.from({ length: count }, (_, index) => `k${index}`).join('.');
}

function indexesPath(count: number): string {
  return '[0]'.repeat(count);
}

function mixedPath(indexCount: number): string {
  return `a${'[0]'.repeat(indexCount)}`;
}

function parseError(raw: unknown): string {
  const result = parseJsonPath(raw);
  if (result.ok) return assert.fail(`应拒绝路径：${JSON.stringify(raw)}`);
  return result.error;
}

function parseSegments(raw: unknown): JsonPathSegment[] {
  const result = parseJsonPath(raw);
  assert.equal(result.ok, true, `应接受路径：${JSON.stringify(raw)}`);
  return result.ok ? result.segments : [];
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

const GENERIC_PATH_ERROR = '路径只能包含键名和数字下标';

const VALID_PATH_CASES: Array<[string, JsonPathSegment[]]> = [
  ['a', [{ key: 'a' }]],
  ['a.b', [{ key: 'a' }, { key: 'b' }]],
  ['$.a.b[0].c', [{ key: 'a' }, { key: 'b' }, { index: 0 }, { key: 'c' }]],
  ['a[0][1]', [{ key: 'a' }, { index: 0 }, { index: 1 }]],
  ['[0]', [{ index: 0 }]],
  ['a-b_c', [{ key: 'a-b_c' }]],
  ['A-Z_09', [{ key: 'A-Z_09' }]],
  ['42', [{ key: '42' }]],
  ['  $.a  ', [{ key: 'a' }]],
  ['a[0000]', [{ key: 'a' }, { index: 0 }]],
  ['a[1234]', [{ key: 'a' }, { index: 1234 }]],
  ['a[0] ', [{ key: 'a' }, { index: 0 }]],
];

const INVALID_PATH_CASES: Array<[unknown, string]> = [
  [null, '路径不能为空'],
  [undefined, '路径不能为空'],
  [42, '路径不能为空'],
  ['', '路径不能为空'],
  ['   ', '路径不能为空'],
  ['a.', GENERIC_PATH_ERROR],
  ['.a', GENERIC_PATH_ERROR],
  ['a..b', GENERIC_PATH_ERROR],
  ['..', GENERIC_PATH_ERROR],
  ['$.', GENERIC_PATH_ERROR],
  ['$', GENERIC_PATH_ERROR],
  ['$$', GENERIC_PATH_ERROR],
  ['$.$.a', GENERIC_PATH_ERROR],
  ['a.*', GENERIC_PATH_ERROR],
  ['*', GENERIC_PATH_ERROR],
  ['@', GENERIC_PATH_ERROR],
  ['a["b"]', GENERIC_PATH_ERROR],
  ['a[?(@)]', GENERIC_PATH_ERROR],
  ['a[-1]', GENERIC_PATH_ERROR],
  ['a[1.5]', GENERIC_PATH_ERROR],
  ['a[12345]', GENERIC_PATH_ERROR],
  ['a[00000]', GENERIC_PATH_ERROR],
  ['a[0]x', GENERIC_PATH_ERROR],
  ['a[0', GENERIC_PATH_ERROR],
  ['a]', GENERIC_PATH_ERROR],
  ['a[]', GENERIC_PATH_ERROR],
  ['a b', GENERIC_PATH_ERROR],
  ['a\tb', GENERIC_PATH_ERROR],
  ['a\nb', GENERIC_PATH_ERROR],
  ['a\u0000b', GENERIC_PATH_ERROR],
  ['a$b', GENERIC_PATH_ERROR],
  ['a😀b', GENERIC_PATH_ERROR],
  ['😀', GENERIC_PATH_ERROR],
  ['a/../b', GENERIC_PATH_ERROR],
  ['a.__proto__.b', GENERIC_PATH_ERROR],
  ['a.constructor', GENERIC_PATH_ERROR],
  ['a.prototype', GENERIC_PATH_ERROR],
  ['a.constructor[0]', GENERIC_PATH_ERROR],
  ['__proto__[0]', GENERIC_PATH_ERROR],
];

const HEADER_INVALID_CASES: Array<[unknown, string, string]> = [
  [null, 'body.assertions.header', '格式不正确'],
  [[], 'body.assertions.header', '格式不正确'],
  ['x', 'body.assertions.header', '格式不正确'],
  [{ name: 'x', extra: 1 }, 'body.assertions.header', '包含未知字段'],
  [{ name: '' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [
    { name: 'x'.repeat(MAX_HEADER_NAME_CHARS + 1) },
    'body.assertions.header.name',
    '头名只能包含字母、数字和 -_',
  ],
  [{ name: 'bad header' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: 'bad\nname' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: 'a\tb' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: 'a\u0000b' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: 'a/b' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: 'a:b' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: 'a"b' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: '(x)' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: 42 }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: '__proto__' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: 'constructor' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: 'Constructor' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [{ name: 'PROTOTYPE' }, 'body.assertions.header.name', '头名只能包含字母、数字和 -_'],
  [
    { name: 'x', value: 'v'.repeat(MAX_HEADER_VALUE_CHARS + 1) },
    'body.assertions.header.value',
    '值最多 200 个字符',
  ],
  [{ name: 'x', value: 5 }, 'body.assertions.header.value', '值最多 200 个字符'],
  [{ name: 'x', value: {} }, 'body.assertions.header.value', '值最多 200 个字符'],
  [{ name: 'x', value: true }, 'body.assertions.header.value', '值最多 200 个字符'],
];

const JSON_FIELD_INVALID_CASES: Array<[unknown, string, string]> = [
  [{ json: { path: 'a', mode: 'exists', unknown: 1 } }, 'body.assertions.json', '包含未知字段'],
  [{ json: { path: 'a', mode: 'other' } }, 'body.assertions.json.mode', '匹配方式只能是存在或等值'],
  [
    { json: { path: 'a', mode: 'equals', value: [1] } },
    'body.assertions.json.value',
    '期望值需为 JSON 字符串、数字、布尔或 null',
  ],
  [
    { json: { path: 'a', mode: 'equals', value: { x: 1 } } },
    'body.assertions.json.value',
    '期望值需为 JSON 字符串、数字、布尔或 null',
  ],
  [
    { json: { path: 'a', mode: 'exists', value: 1 } },
    'body.assertions.json.value',
    '存在判断不接受期望值',
  ],
];

test('断言模块常量与 DANGEROUS_KEYS 冻结值', () => {
  assert.equal(MAX_BODY_BYTES, 256 * 1024);
  assert.equal(MAX_KEYWORD_CHARS, 200);
  assert.equal(MAX_JSON_PATH_CHARS, 256);
  assert.equal(MAX_JSON_SEGMENTS, 16);
  assert.equal(MAX_HEADER_NAME_CHARS, 64);
  assert.equal(MAX_HEADER_VALUE_CHARS, 200);
  assert.equal(MAX_ASSERTIONS_BYTES, 4096);
  assert.equal(MIN_RESPONSE_THRESHOLD_MS, 100);
  assert.equal(MAX_RESPONSE_THRESHOLD_MS, 60_000);
  assert.deepEqual(DANGEROUS_KEYS, ['__proto__', 'constructor', 'prototype']);
  assert.equal(Object.isFrozen(DANGEROUS_KEYS), true);
});

test('parseJsonPath 合法路径：点号键、下标、可选 $.、空白 trim', () => {
  for (const [raw, expected] of VALID_PATH_CASES) {
    assert.deepEqual(parseSegments(raw), expected, raw);
  }
  assert.deepEqual(parseSegments('$.a.b[0].c'), [
    { key: 'a' },
    { key: 'b' },
    { index: 0 },
    { key: 'c' },
  ]);
});

test('parseJsonPath 段数上限 16 与长度上限 256', () => {
  assert.equal(parseSegments(keysPath(16)).length, 16);
  assert.equal(parseSegments(indexesPath(16)).length, 16);
  assert.equal(parseSegments(mixedPath(15)).length, 16);
  assert.equal(parseError(keysPath(17)), '路径最多 16 段');
  assert.equal(parseError(indexesPath(17)), '路径最多 16 段');
  assert.equal(parseError(mixedPath(16)), '路径最多 16 段');
  const maxKey = 'a'.repeat(MAX_JSON_PATH_CHARS);
  const maxTwo = `${'a'.repeat(MAX_JSON_PATH_CHARS - 2)}.b`;
  assert.equal(maxKey.length, 256);
  assert.equal(maxTwo.length, 256);
  assert.deepEqual(parseSegments(maxKey), [{ key: maxKey }]);
  assert.deepEqual(parseSegments(maxTwo), [
    { key: 'a'.repeat(MAX_JSON_PATH_CHARS - 2) },
    { key: 'b' },
  ]);
  assert.equal(parseError('a'.repeat(MAX_JSON_PATH_CHARS + 1)), '路径最多 256 个字符');
  assert.equal(parseError(`${'a'.repeat(MAX_JSON_PATH_CHARS - 1)}.b`), '路径最多 256 个字符');
});

test('parseJsonPath 非法语法与危险键拒绝（精确错误文案）', () => {
  for (const [raw, error] of INVALID_PATH_CASES) {
    assert.deepEqual(parseJsonPath(raw), { ok: false, error }, JSON.stringify(raw));
  }
  for (const dangerous of DANGEROUS_KEYS) {
    assert.equal(parseJsonPath(dangerous).ok, false, dangerous);
    assert.equal(parseJsonPath(`a.${dangerous}`).ok, false, dangerous);
  }
});

test('parseJsonPath 危险键大小写/前后缀按当前契约：仅精确小写拒绝', () => {
  for (const raw of [
    'Constructor',
    '__PROTO__',
    'PROTOtype',
    'a.Constructor',
    '__proto__x',
    'a.constructor_',
  ]) {
    const result = parseJsonPath(raw);
    assert.equal(result.ok, true, raw);
  }
  assert.deepEqual(parseSegments('a.Constructor'), [{ key: 'a' }, { key: 'Constructor' }]);
  assert.deepEqual(parseSegments('__PROTO__'), [{ key: '__PROTO__' }]);
});

test('lookupJsonPath 自有属性、数组范围、缺失与 null/原始值安全', () => {
  const root = { a: { b: [10, { c: null }] }, n: 0, f: false, s: '' };
  assert.deepEqual(lookupJsonPath(root, [{ key: 'a' }, { key: 'b' }, { index: 0 }]), {
    found: true,
    value: 10,
  });
  assert.deepEqual(lookupJsonPath(root, [{ key: 'a' }, { key: 'b' }, { index: 1 }, { key: 'c' }]), {
    found: true,
    value: null,
  });
  assert.deepEqual(lookupJsonPath(root, [{ key: 'n' }]), { found: true, value: 0 });
  assert.deepEqual(lookupJsonPath(root, [{ key: 'f' }]), { found: true, value: false });
  assert.deepEqual(lookupJsonPath(root, [{ key: 's' }]), { found: true, value: '' });
  assert.deepEqual(lookupJsonPath(root, [{ key: 'a' }, { key: 'b' }, { index: 2 }]), {
    found: false,
  });
  assert.deepEqual(lookupJsonPath(root, [{ key: 'a' }, { key: 'x' }]), { found: false });
  assert.deepEqual(lookupJsonPath(root, [{ key: 'a' }, { key: 'b' }, { index: 0 }, { key: 'c' }]), {
    found: false,
  });
  assert.deepEqual(lookupJsonPath({ a: { 0: 'x' } }, [{ key: 'a' }, { index: 0 }]), {
    found: false,
  });
  for (const primitive of [null, 5, 'abc', true]) {
    assert.deepEqual(lookupJsonPath(primitive, [{ key: 'a' }]), { found: false });
    assert.deepEqual(lookupJsonPath(primitive, [{ index: 0 }]), { found: false });
  }
  assert.deepEqual(lookupJsonPath(null, [{ index: 0 }]), { found: false });
  assert.deepEqual(lookupJsonPath(null, []), { found: true, value: null });
  assert.deepEqual(lookupJsonPath(5, []), { found: true, value: 5 });
});

test('lookupJsonPath 原型链：Object.hasOwn 只读自有属性且危险键不可达', () => {
  assert.deepEqual(lookupJsonPath({}, [{ key: 'toString' }]), { found: false });
  assert.deepEqual(lookupJsonPath({}, [{ key: 'constructor' }]), { found: false });
  assert.deepEqual(lookupJsonPath({ toString: 'own' }, [{ key: 'toString' }]), {
    found: true,
    value: 'own',
  });
  assert.deepEqual(lookupJsonPath({ constructor: 'own' }, [{ key: 'constructor' }]), {
    found: false,
  });
  const inherited = Object.create({ inherited: 1 }) as Record<string, unknown>;
  inherited.own = 2;
  assert.deepEqual(lookupJsonPath(inherited, [{ key: 'inherited' }]), { found: false });
  assert.deepEqual(lookupJsonPath(inherited, [{ key: 'own' }]), { found: true, value: 2 });
  const protoParsed = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
  assert.deepEqual(lookupJsonPath(protoParsed, [{ key: '__proto__' }]), { found: false });
  assert.equal(({} as Record<string, unknown>).polluted, undefined);
  const ownDangerous = Object.fromEntries([
    ['__proto__', 1],
    ['constructor', 2],
    ['prototype', 3],
  ]);
  for (const key of DANGEROUS_KEYS) {
    assert.deepEqual(lookupJsonPath(ownDangerous, [{ key }]), { found: false }, key);
  }
  assert.deepEqual(lookupJsonPath({ Constructor: 'c' }, [{ key: 'Constructor' }]), {
    found: true,
    value: 'c',
  });
  assert.deepEqual(lookupJsonPath({}, [{ key: 'Constructor' }]), { found: false });
  const bare = Object.create(null) as Record<string, unknown>;
  bare.a = 1;
  assert.deepEqual(lookupJsonPath(bare, [{ key: 'a' }]), { found: true, value: 1 });
});

test('保存校验与运行求值共用 parseJsonPath：非法路径一致拒绝且不回显值', () => {
  const invalidPaths = ['__proto__', 'a.*', 'a..b', 'a["b"]', 'a[?(@)]', 'a.secret-token$'];
  for (const raw of invalidPaths) {
    const message = parseError(raw);
    const validation = validateAssertions(
      { json: { path: raw, mode: 'exists' } },
      {
        type: 'http',
        timeoutSeconds: 10,
      },
    );
    assert.deepEqual(validation.value, {});
    assert.deepEqual(validation.errors, [{ path: 'body.assertions.json.path', message }]);
    assert.equal(JSON.stringify(validation.errors).includes('secret-token'), false);
    const runtime = evaluateBodyAssertions({ json: { path: raw, mode: 'exists' } }, '{"a":1}');
    assert.deepEqual(runtime, { ok: false, reason: 'json_path_missing' });
    assert.deepEqual(Object.keys(runtime).sort(), ['ok', 'reason']);
  }
  const leak = validateAssertions({ json: { path: 'a', mode: 'equals', value: ['secret-value'] } });
  assert.equal(JSON.stringify(leak.errors).includes('secret-value'), false);
});

test('正文断言顺序、JSON 等值与缺失原因码', () => {
  assert.deepEqual(evaluateBodyAssertions({ json: { path: 'a', mode: 'exists' } }, '{"a":null}'), {
    ok: true,
  });
  assert.deepEqual(
    evaluateBodyAssertions({ json: { path: 'a', mode: 'equals', value: null } }, '{"a":null}'),
    { ok: true },
  );
  assert.deepEqual(
    evaluateBodyAssertions({ json: { path: '[0].x', mode: 'equals', value: 1 } }, '[{"x":1}]'),
    { ok: true },
  );
  assert.deepEqual(
    evaluateBodyAssertions({ json: { path: 'a[1]', mode: 'exists' } }, '{"a":[1]}'),
    { ok: false, reason: 'json_path_missing' },
  );
  assert.deepEqual(
    evaluateBodyAssertions({ json: { path: 'a', mode: 'equals', value: 'x' } }, '{"a":"y"}'),
    { ok: false, reason: 'json_value_mismatch' },
  );
  assert.deepEqual(evaluateBodyAssertions({ json: { path: 'a', mode: 'exists' } }, 'not-json'), {
    ok: false,
    reason: 'json_invalid',
  });
  assert.deepEqual(evaluateBodyAssertions({ bodyContains: 'a', bodyNotContains: 'a' }, 'a'), {
    ok: false,
    reason: 'keyword_present',
  });
  assert.deepEqual(
    evaluateBodyAssertions(
      { bodyContains: 'a', json: { path: 'x', mode: 'exists' } },
      'not json with a',
    ),
    { ok: false, reason: 'json_invalid' },
  );
  assert.deepEqual(
    evaluateBodyAssertions(
      { json: { path: 'Constructor', mode: 'equals', value: 1 } },
      '{"Constructor":1}',
    ),
    { ok: true },
  );
});

test('validateAssertions 字段校验：JSON 模式/期望值/未知字段/HEAD/非 HTTP', () => {
  const ctx = { type: 'http', method: 'GET', timeoutSeconds: 10 };
  assert.deepEqual(validateAssertions(null, ctx), { value: {}, errors: [] });
  assert.deepEqual(validateAssertions({ bodyContains: 'x' }, { type: 'tcp' }), {
    value: {},
    errors: [],
  });
  assert.deepEqual(validateAssertions('x', ctx), {
    value: {},
    errors: [{ path: 'body.assertions', message: '格式不正确' }],
  });
  assert.deepEqual(
    validateAssertions({ json: { path: ' a.b ', mode: 'equals', value: false } }, ctx),
    { value: { json: { path: 'a.b', mode: 'equals', value: false } }, errors: [] },
  );
  assert.deepEqual(validateAssertions({ json: { path: 'a', mode: 'exists' } }, ctx).value, {
    json: { path: 'a', mode: 'exists' },
  });
  for (const [input, errorPath, message] of JSON_FIELD_INVALID_CASES) {
    const result = validateAssertions(input, ctx);
    assert.deepEqual(result.value, {});
    assert.ok(result.errors.some((item) => item.path === errorPath && item.message === message));
  }
  const headBody = validateAssertions(
    { bodyContains: 'ok', json: { path: 'a', mode: 'exists' } },
    { type: 'http', method: 'HEAD', timeoutSeconds: 10 },
  );
  assert.equal(headBody.errors.length, 2);
  for (const error of headBody.errors) {
    assert.equal(error.path, 'body.assertions');
    assert.equal(error.message, 'HEAD 不支持正文断言');
  }
  const headOk = validateAssertions(
    { header: { name: 'X-Test' }, maxResponseMs: 100 },
    { type: 'http', method: 'HEAD', timeoutSeconds: 10 },
  );
  assert.deepEqual(headOk.errors, []);
});

test('响应头断言校验：名称 token/控制字符/危险键/长度、值长度与归一化', () => {
  const valid = validateAssertions({ header: { name: 'X-Health', value: 'ok' } });
  assert.deepEqual(valid, { value: { header: { name: 'x-health', value: 'ok' } }, errors: [] });
  const maxName = 'x'.repeat(MAX_HEADER_NAME_CHARS);
  const maxValue = 'v'.repeat(MAX_HEADER_VALUE_CHARS);
  assert.deepEqual(validateAssertions({ header: { name: maxName, value: maxValue } }).errors, []);
  assert.deepEqual(validateAssertions({ header: { name: '1' } }).value, {
    header: { name: '1', value: '' },
  });
  for (const [header, errorPath, message] of HEADER_INVALID_CASES) {
    const result = validateAssertions({ header });
    assert.deepEqual(result.value, {}, JSON.stringify(header));
    assert.ok(
      result.errors.some((item) => item.path === errorPath && item.message === message),
      JSON.stringify(header),
    );
  }
});

test('响应头求值：危险头名与自有键边界', () => {
  assert.deepEqual(evaluateHeaderAssertion({ header: { name: 'x-a' } }, { 'x-a': '1' }), {
    ok: true,
  });
  assert.deepEqual(evaluateHeaderAssertion({ header: { name: 'x-a' } }, {}), {
    ok: false,
    reason: 'header_missing',
  });
  assert.deepEqual(
    evaluateHeaderAssertion(
      { header: { name: 'constructor', value: 'x' } },
      {
        constructor: 'x',
      },
    ),
    { ok: false, reason: 'header_missing' },
  );
  assert.deepEqual(
    evaluateHeaderAssertion({ header: { name: 'x-a', value: 'b' } }, { 'x-a': ['a', 'abc'] }),
    { ok: true },
  );
  assert.deepEqual(
    evaluateHeaderAssertion({ header: { name: 'x-a', value: 'b' } }, { 'x-a': 'aaa' }),
    { ok: false, reason: 'header_value_mismatch' },
  );
});

test('断言大小 4 KiB 与 keyword 200 码点边界', () => {
  const base = JSON.stringify({ json: { path: 'a', mode: 'equals', value: '' } });
  const overhead = Buffer.byteLength(base, 'utf8');
  const valueAtLimit = 'x'.repeat(MAX_ASSERTIONS_BYTES - overhead);
  const atLimit = { json: { path: 'a', mode: 'equals', value: valueAtLimit } };
  assert.equal(Buffer.byteLength(JSON.stringify(atLimit), 'utf8'), MAX_ASSERTIONS_BYTES);
  assert.deepEqual(validateAssertions(atLimit).errors, []);
  const overLimit = { json: { path: 'a', mode: 'equals', value: `${valueAtLimit}x` } };
  const over = validateAssertions(overLimit);
  assert.deepEqual(over.value, {});
  assert.ok(
    over.errors.some(
      (item) => item.path === 'body.assertions' && item.message === '断言配置过长，请精简。',
    ),
  );
  const emoji200 = '😀'.repeat(MAX_KEYWORD_CHARS);
  assert.deepEqual(validateAssertions({ bodyContains: emoji200 }).errors, []);
  const emoji201 = validateAssertions({ bodyContains: `${emoji200}😀` });
  assert.deepEqual(emoji201.errors, [
    { path: 'body.assertions.bodyContains', message: '需要 1–200 个字符' },
  ]);
  assert.deepEqual(validateAssertions({ bodyContains: '' }).errors, [
    { path: 'body.assertions.bodyContains', message: '需要 1–200 个字符' },
  ]);
  assert.deepEqual(validateAssertions({ bodyContains: 5 }).errors, [
    { path: 'body.assertions.bodyContains', message: '需要字符串' },
  ]);
});

test('maxResponseMs 边界：100/60000 整数且小于超时', () => {
  const ctx10 = { type: 'http', timeoutSeconds: 10 };
  assert.deepEqual(validateAssertions({ maxResponseMs: 100 }, ctx10), {
    value: { maxResponseMs: 100 },
    errors: [],
  });
  assert.deepEqual(validateAssertions({ maxResponseMs: 9999 }, ctx10).errors, []);
  assert.deepEqual(validateAssertions({ maxResponseMs: 99 }, ctx10).errors, [
    { path: 'body.assertions.maxResponseMs', message: '需为 100–60000 的整数' },
  ]);
  assert.deepEqual(validateAssertions({ maxResponseMs: 60001 }, ctx10).errors, [
    { path: 'body.assertions.maxResponseMs', message: '需为 100–60000 的整数' },
  ]);
  assert.deepEqual(validateAssertions({ maxResponseMs: 100.5 }, ctx10).errors, [
    { path: 'body.assertions.maxResponseMs', message: '需为 100–60000 的整数' },
  ]);
  assert.deepEqual(validateAssertions({ maxResponseMs: '100' }, ctx10).errors, [
    { path: 'body.assertions.maxResponseMs', message: '需为 100–60000 的整数' },
  ]);
  assert.deepEqual(validateAssertions({ maxResponseMs: 10000 }, ctx10).errors, [
    { path: 'body.assertions.maxResponseMs', message: '需小于超时 10000 ms' },
  ]);
  assert.deepEqual(
    validateAssertions({ maxResponseMs: 10000 }, { type: 'http', timeoutSeconds: 11 }),
    {
      value: { maxResponseMs: 10000 },
      errors: [],
    },
  );
  assert.deepEqual(
    validateAssertions({ maxResponseMs: 60000 }, { type: 'http', timeoutSeconds: 61 }),
    { value: { maxResponseMs: 60000 }, errors: [] },
  );
  assert.deepEqual(validateAssertions({ maxResponseMs: 60000 }, ctx10).errors, [
    { path: 'body.assertions.maxResponseMs', message: '需小于超时 10000 ms' },
  ]);
});

test('assertions.ts 静态边界：无 eval/new Function/vm/外部 JSONPath 导入', () => {
  const source = stripComments(fs.readFileSync(ASSERTIONS_SOURCE, 'utf8'));
  assert.equal(/\beval\s*\(/.test(source), false, '不得出现 eval(');
  assert.equal(/\bnew\s+Function\b/.test(source), false, '不得出现 new Function');
  assert.equal(/node:vm|['"]vm['"]|\brequire\s*\(\s*['"]vm/.test(source), false, '不得使用 vm');
  assert.equal(/\bimport\s*\(/.test(source), false, '不得动态导入');
  assert.equal(/^\s*import\s/m.test(source), false, '不得导入任何模块');
  assert.equal(/\brequire\s*\(/.test(source), false, '不得 require');
  assert.equal(
    /jsonpath-plus|jsonpath_lib|jsonpath\.query|from\s+['"][^'"]*jsonpath/i.test(source),
    false,
    '不得依赖外部 JSONPath 库',
  );
  assert.equal(/\bprocess\.env\b/.test(source), false);
  assert.equal(/\bconsole\./.test(source), false);
  assert.ok(source.includes('Object.hasOwn'), '查找必须使用 Object.hasOwn');
  assert.ok(source.includes('DANGEROUS'), '必须保留危险键检查');
});

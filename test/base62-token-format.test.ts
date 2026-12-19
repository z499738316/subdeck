/*
 * 随机 base62 / 访问令牌格式直接单测：
 * 两模块不同的长度/字母表契约、nanoid 无偏采样与 node:crypto 随机源、
 * 调用方格式（hk_/sk-/pat_）、safeEqualText 常量时间语义与 sha256Hex。
 * 全部使用合成值，不写文件、不联网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as base62 from '../src/shared/base62.js';
import * as tokenFormat from '../src/shared/token-format.js';
import { HOST_TOKEN_PATTERN, generateHostToken } from '../src/shared/host-token.js';
import { PAT_PATTERN, generatePatToken, isPatToken } from '../src/modules/auth/pat/format.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALPHANUMERIC = /^[A-Za-z0-9]+$/;
const SAMPLE_LENGTH = 62_000;

function assertLooseUniform(sample: string, label: string) {
  const counts = new Map<string, number>();
  for (const char of sample) counts.set(char, (counts.get(char) ?? 0) + 1);
  assert.equal(counts.size, 62, `${label} 未覆盖全部 62 个字符`);
  for (const [char, count] of counts) {
    assert.ok(count >= 800 && count <= 1200, `${label} 字符 ${char} 计数异常：${count}`);
  }
}

test('base62 模块：正整数长度、字母表覆盖、无重复且长度边界严格', () => {
  for (const length of [1, 32, 48]) {
    const value = base62.randomBase62(length);
    assert.equal(value.length, length);
    assert.match(value, ALPHANUMERIC);
  }
  const values = new Set(Array.from({ length: 50 }, () => base62.randomBase62(32)));
  assert.equal(values.size, 50);
  for (const bad of [0, -1, 2.5, NaN, Infinity, 'abc', '', null, undefined]) {
    assert.throws(() => base62.randomBase62(bad as number), RangeError, String(bad));
  }
  assert.equal(base62.randomBase62('5' as unknown as number).length, 5);
  assert.throws(() => base62.randomBase62(Number.MAX_SAFE_INTEGER + 1), RangeError);
});

test('token-format 模块：允许 0、字母表/长度前缀与 sk- 令牌格式保持', () => {
  assert.equal(tokenFormat.randomBase62(0), '');
  for (const length of [1, 32, 48]) {
    const value = tokenFormat.randomBase62(length);
    assert.equal(value.length, length);
    assert.match(value, ALPHANUMERIC);
  }
  for (const bad of [-1, 2.5, NaN, Infinity, 'abc', undefined]) {
    assert.throws(() => tokenFormat.randomBase62(bad as number), RangeError, String(bad));
  }
  for (const [value, expected] of [
    ['5', 5],
    ['0', 0],
    ['', 0],
    [null, 0],
  ] as Array<[unknown, number]>) {
    assert.equal(tokenFormat.randomBase62(value as number).length, expected, String(value));
  }
  assert.equal(tokenFormat.ACCESS_TOKEN_PREFIX, 'sk-');
  assert.equal(tokenFormat.ACCESS_TOKEN_BODY_LENGTH, 48);
  assert.equal(tokenFormat.ACCESS_TOKEN_LENGTH, 51);
  const tokens = new Set<string>();
  for (let index = 0; index < 50; index += 1) {
    const token = tokenFormat.generateAccessToken();
    assert.equal(token.length, 51);
    assert.match(token, tokenFormat.ACCESS_TOKEN_PATTERN);
    assert.match(token, /^sk-[A-Za-z0-9]{48}$/);
    tokens.add(token);
  }
  assert.equal(tokens.size, 50);
});

test('两模块大样本分布覆盖全部 62 字符且计数保持宽松均匀', () => {
  const first = base62.randomBase62(SAMPLE_LENGTH);
  assert.match(first, ALPHANUMERIC);
  assertLooseUniform(first, 'base62');
  const second = tokenFormat.randomBase62(SAMPLE_LENGTH);
  assert.match(second, ALPHANUMERIC);
  assertLooseUniform(second, 'token-format');
});

test('调用方格式：hk_+32、pat_+48、sk-+48 前缀/长度/字母表保持', () => {
  for (let index = 0; index < 10; index += 1) {
    const hostToken = generateHostToken();
    assert.equal(hostToken.length, 35);
    assert.match(hostToken, HOST_TOKEN_PATTERN);
    const pat = generatePatToken();
    assert.equal(pat.length, 52);
    assert.match(pat, PAT_PATTERN);
    assert.equal(isPatToken(pat), true);
  }
  assert.equal(isPatToken('pat_short'), false);
  assert.equal(isPatToken('sk-' + 'A'.repeat(48)), false);
  assert.equal(isPatToken(`pat_${'A'.repeat(48)}`), true);
});

test('safeEqualText 常量时间语义与历史非字符串/空值转换保持', () => {
  assert.equal(base62.safeEqualText('abc', 'abc'), true);
  assert.equal(base62.safeEqualText('abc', 'abd'), false);
  assert.equal(base62.safeEqualText('abc', 'xbc'), false);
  assert.equal(base62.safeEqualText('abc', 'abcd'), false);
  assert.equal(base62.safeEqualText('', ''), true);
  assert.equal(base62.safeEqualText('中文', '中文'), true);
  assert.equal(base62.safeEqualText('中文', '中'), false);
  assert.equal(base62.safeEqualText(null, undefined), true);
  assert.equal(base62.safeEqualText(null, ''), true);
  assert.equal(base62.safeEqualText(null, 'x'), false);
  assert.equal(base62.safeEqualText(123, '123'), true);
  assert.equal(base62.safeEqualText(123, 124), false);
  assert.equal(base62.safeEqualText(false, 'false'), true);
  assert.equal(base62.safeEqualText(undefined, 'undefined'), false);
});

test('sha256Hex 摘要与字符串/number/UTF-8 语义不变', () => {
  assert.equal(
    base62.sha256Hex('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(
    base62.sha256Hex(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(base62.sha256Hex(123), base62.sha256Hex('123'));
  assert.equal(base62.sha256Hex(null), base62.sha256Hex('null'));
  assert.equal(base62.sha256Hex('中文').length, 64);
});

test('静态边界：两模块导入 nanoid 并用 node:crypto，无 Math.random 与手工取模采样', () => {
  const base62Source = fs.readFileSync(path.join(root, 'src/shared/base62.ts'), 'utf8');
  const tokenSource = fs.readFileSync(path.join(root, 'src/shared/token-format.ts'), 'utf8');
  for (const source of [base62Source, tokenSource]) {
    assert.match(source, /from 'nanoid'/);
    assert.match(source, /customRandom/);
    assert.doesNotMatch(source, /Math\.random/);
    assert.doesNotMatch(source, /%\s*(?:BASE62|62\b)/);
  }
  assert.match(base62Source, /crypto\.randomBytes/);
  assert.match(base62Source, /crypto\.timingSafeEqual/);
  assert.match(base62Source, /'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'/);
  assert.match(tokenSource, /from 'node:crypto'/);
  assert.match(tokenSource, /randomBytes/);
  assert.match(tokenSource, /'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'/);
});

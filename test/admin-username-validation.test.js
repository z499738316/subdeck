// isValidAdminUsername 拒绝集合（S3-4c）：auth.js 的 /[\s\x00-\x1f]/ 只加行尾 eslint-disable，
// 拒绝集合必须与改动前一致：C0 控制字符 + ECMAScript \s（含 Unicode 空白）；0x7f 当前不被拒（只记录现状）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-admin-username-test-'));
process.env.DATA_DIR = dataDir;

const { isValidAdminUsername } = await import('../src/auth.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* 临时目录清理失败不影响结论 */
  }
});

// ECMAScript WhiteSpace + LineTerminator（\s 的定义），独立写死，不从被测正则推导。
const UNICODE_WHITESPACE = [
  0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020, 0x00a0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003,
  0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
  0xfeff,
];

function expectedRejected() {
  const set = new Set(UNICODE_WHITESPACE);
  for (let cp = 0x00; cp <= 0x1f; cp += 1) set.add(cp);
  return [...set].sort((a, b) => a - b);
}

function hex(cp) {
  return `0x${cp.toString(16).padStart(4, '0')}`;
}

test('合法基准用户名被接受', () => {
  assert.equal(isValidAdminUsername('abcd'), true);
  assert.equal(isValidAdminUsername('ab-cd'), true);
});

test('BMP 0x0000–0xFFFF：中间字符的拒绝集合 == C0 控制字符 + Unicode 空白', () => {
  const rejected = [];
  for (let cp = 0x0000; cp <= 0xffff; cp += 1) {
    if (!isValidAdminUsername(`ab${String.fromCharCode(cp)}cd`)) rejected.push(cp);
  }
  assert.deepEqual(rejected.map(hex), expectedRejected().map(hex));
});

test('边界码点：C0 与 Unicode 空白被拒，0x7f 与普通字符不被拒（现状记录）', () => {
  for (const cp of [0x00, 0x01, 0x09, 0x0a, 0x0d, 0x1b, 0x1f, 0x20, 0xa0, 0x2028, 0x3000, 0xfeff]) {
    assert.equal(isValidAdminUsername(`ab${String.fromCharCode(cp)}cd`), false, hex(cp));
  }
  // 0x7f（DEL）不在 /[\s\x00-\x1f]/ 内，当前不被拒；本任务只记录现状，不修。
  for (const cp of [0x7f, 0x21, 0x7e, 0x80, 0x9f, 0x200b, 0xffff]) {
    assert.equal(isValidAdminUsername(`ab${String.fromCharCode(cp)}cd`), true, hex(cp));
  }
});

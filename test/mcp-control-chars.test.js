import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * S3-3b 控制字符校验边界（isControlFree 语义冻结）：
 * - 经已导出的 normalizeMcpServerInput 覆盖 stdio 参数与 URL 两条调用路径；
 * - 判定集合必须严格等于 U+0000–U+001F 加 U+007F；
 * - 仅使用临时 DATA_DIR，不触碰仓库 data/。
 */

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-mcp-control-chars-'));
process.env.DATA_DIR = dataDir;
process.env.ADMIN_PASSWORD = '';

const { normalizeMcpServerInput } = await import('../src/mcp.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const CONTROL_MESSAGE = '参数包含控制字符';

function stdioArgDetails(arg) {
  const result = normalizeMcpServerInput({
    name: 'ctl-boundary',
    transport: 'stdio',
    config: { command: 'node', args: [arg] },
  });
  return result.errorDetails.filter((item) => item.field === 'args[0]');
}

function urlDetails(url) {
  const result = normalizeMcpServerInput({
    name: 'ctl-boundary',
    transport: 'http',
    config: { url, allowPrivate: true },
  });
  return result.errorDetails.filter((item) => item.field === 'url');
}

const REJECTED = [0x00, 0x1f, 0x7f];
const ACCEPTED = [0x20, 0x7e, 0x80];

for (const code of REJECTED) {
  const hex = `0x${code.toString(16).padStart(2, '0')}`;
  test(`stdio 参数含 ${hex} 被拒绝并报参数包含控制字符`, () => {
    const details = stdioArgDetails(`a${String.fromCharCode(code)}b`);
    assert.deepEqual(details, [{ field: 'args[0]', index: 0, message: CONTROL_MESSAGE }]);
  });
  test(`URL 含 ${hex} 被拒绝`, () => {
    const details = urlDetails(`http://127.0.0.1/a${String.fromCharCode(code)}b`);
    assert.deepEqual(details, [{ field: 'url', message: 'URL 包含非法字符' }]);
  });
}

for (const code of ACCEPTED) {
  const hex = `0x${code.toString(16).padStart(2, '0')}`;
  test(`stdio 参数含 ${hex} 不因控制字符被拒`, () => {
    assert.deepEqual(stdioArgDetails(`a${String.fromCharCode(code)}b`), []);
  });
}

test('URL 含 0x20 仍被空白校验拒绝（现状）', () => {
  assert.deepEqual(urlDetails('http://127.0.0.1/a b'), [
    { field: 'url', message: 'URL 包含非法字符' },
  ]);
});

test('URL 含 0x7e / 0x80 不因控制字符被拒', () => {
  assert.deepEqual(urlDetails('http://127.0.0.1/a~b'), []);
  assert.deepEqual(urlDetails('http://127.0.0.1/a\u0080b'), []);
});

test('普通 ASCII 与空串参数不因控制字符被拒', () => {
  assert.deepEqual(stdioArgDetails('--port=8080'), []);
  assert.deepEqual(stdioArgDetails(''), []);
});

test('BMP 全部码元：仅 U+0000–U+001F 与 U+007F 被拒', () => {
  for (let code = 0; code <= 0xffff; code += 1) {
    const rejected = code <= 0x1f || code === 0x7f;
    const details = stdioArgDetails(`x${String.fromCharCode(code)}y`);
    assert.equal(details.length, rejected ? 1 : 0, `code 0x${code.toString(16)}`);
  }
});

test('代理对与孤立代理项不因控制字符被拒', () => {
  assert.deepEqual(stdioArgDetails('x\u{1F600}y'), []);
  assert.deepEqual(stdioArgDetails('x\uD83Dy'), []);
  assert.deepEqual(stdioArgDetails('x\uDE00y'), []);
});

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

/*
 * 试调用截断上限纯函数：默认 20,000；name 或 originalName 为
 * fetch_url / fetch_raw 时 64,000。先设置临时 DATA_DIR 再动态 import，
 * 避免 src/modules/mcp/test-call.js → src/db.js 触碰仓库 data/。
 */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-test-call-limits-'));
process.env.DATA_DIR = dataDir;

const { testCallResultLimit, TEST_CALL_RESULT_LIMIT, TEST_CALL_RESULT_LIMIT_FETCH } =
  await import('../src/modules/mcp/test-call.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('默认上限 20,000，fetch_url / fetch_raw 上限 64,000', () => {
  assert.equal(TEST_CALL_RESULT_LIMIT, 20_000);
  assert.equal(TEST_CALL_RESULT_LIMIT_FETCH, 64_000);
});

test('name 命中 fetch_url / fetch_raw 时使用 64,000', () => {
  assert.equal(testCallResultLimit({ name: 'fetch_url' }), 64_000);
  assert.equal(testCallResultLimit({ name: 'fetch_raw' }), 64_000);
});

test('originalName 命中 fetch_url / fetch_raw 时使用 64,000', () => {
  assert.equal(testCallResultLimit({ name: 'custom_fetch', originalName: 'fetch_url' }), 64_000);
  assert.equal(testCallResultLimit({ name: 'custom_raw', originalName: 'fetch_raw' }), 64_000);
});

test('其他工具名保持默认 20,000', () => {
  assert.equal(testCallResultLimit({ name: 'echo' }), 20_000);
  assert.equal(testCallResultLimit({ name: 'fetch_url_backup' }), 20_000);
  assert.equal(testCallResultLimit({ name: 'FETCH_URL' }), 20_000);
  assert.equal(testCallResultLimit({}), 20_000);
  assert.equal(testCallResultLimit(null), 20_000);
});

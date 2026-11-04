import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-substore-input-test-'));
process.env.DATA_DIR = dataDir;

const { assertSubscriptionUrls, createSubscription } = await import('../src/substore.js');
const { db } = await import('../src/db.js');

test.after(() => {
  try {
    db.close();
  } catch {
    /* already closed */
  }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('订阅地址支持 http/https 与多行 URL', () => {
  assert.deepEqual(
    assertSubscriptionUrls(
      'https://a.example/sub?token=1\nhttp://b.example/sub\n'
    ),
    ['https://a.example/sub?token=1', 'http://b.example/sub']
  );
});

test('订阅地址拒绝非 http/https、账号密码和非法 URL', () => {
  assert.throws(() => assertSubscriptionUrls('ftp://a.example/sub'), /只支持 http\/https/);
  assert.throws(
    () => assertSubscriptionUrls('https://user:pass@a.example/sub'),
    /不能包含账号密码/
  );
  assert.throws(() => assertSubscriptionUrls('not-a-url'), /不是合法的 URL/);
  assert.throws(
    () => assertSubscriptionUrls(`https://a.example/${'x'.repeat(2048)}`),
    /不能超过 2048 个字符/
  );
});

test('创建订阅前会校验 URL 与合并方式', async () => {
  await assert.rejects(
    createSubscription({
      name: 'bad-url',
      source: 'remote',
      url: 'ftp://a.example/sub',
    }),
    /只支持 http\/https/
  );
  await assert.rejects(
    createSubscription({
      name: 'bad-merge',
      source: 'remote',
      url: 'https://a.example/sub',
      mergeSources: 'newest',
    }),
    /未知的合并来源方式/
  );
  await assert.rejects(
    createSubscription({
      name: 'bad-source',
      source: 'database',
      url: 'https://a.example/sub',
    }),
    /未知的订阅来源类型/
  );
});

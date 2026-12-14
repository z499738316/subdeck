import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-auth-guard-test-'));
process.env.DATA_DIR = dataDir;

// B7：改指 3.0 注入式 auth 服务（createAuthService），不再使用旧门面/旧 DB。
const { createAuthService } = await import('../src/modules/auth/core/service.js');
const memorySettings = (() => {
  const values = new Map();
  return {
    get: (key: string) => values.get(key),
    set: (key: string, value: unknown) => {
      values.set(key, value);
    },
  };
})();
const auth = createAuthService({ settings: memorySettings, dataDir, env: {} });
const { beginLoginAttempt, finishLoginAttempt, abandonLoginAttempt, clearLoginFailures } = auth;

test.after(() => {
  auth.dispose?.();
  try {
    fs.rmSync(dataDir, { recursive: true, force: true });
  } catch {
    /* Windows 下偶发文件锁，保留临时目录即可 */
  }
});

test('并发登录在密码校验前占位，同一 IP 最多 6 个进行中的校验', () => {
  const ip = '198.51.100.10';
  clearLoginFailures(ip);
  for (let index = 0; index < 6; index += 1) {
    assert.equal(beginLoginAttempt(ip), true);
  }
  assert.equal(beginLoginAttempt(ip), false, '第 7 个并发请求应在进入 scrypt 前被拒绝');

  // 4 个失败、2 个因基础设施异常放弃：失败计数为 4，占位全部释放。
  for (let index = 0; index < 4; index += 1) finishLoginAttempt(ip, false);
  for (let index = 0; index < 2; index += 1) abandonLoginAttempt(ip);

  assert.equal(beginLoginAttempt(ip), true);
  assert.equal(beginLoginAttempt(ip), true);
  assert.equal(beginLoginAttempt(ip), false, '失败 4 次后只允许再并发 2 次');
  finishLoginAttempt(ip, false);
  finishLoginAttempt(ip, false);
  assert.equal(beginLoginAttempt(ip), false, '累计 6 次失败后应锁定');
  clearLoginFailures(ip);
});

test('成功登录清零失败计数，基础设施异常只释放占位', () => {
  const ip = '198.51.100.11';
  clearLoginFailures(ip);
  for (let index = 0; index < 5; index += 1) {
    assert.equal(beginLoginAttempt(ip), true);
    finishLoginAttempt(ip, false);
  }
  assert.equal(beginLoginAttempt(ip), true);
  abandonLoginAttempt(ip);
  assert.equal(beginLoginAttempt(ip), true);
  finishLoginAttempt(ip, true);

  for (let index = 0; index < 6; index += 1) {
    assert.equal(beginLoginAttempt(ip), true);
  }
  assert.equal(beginLoginAttempt(ip), false);
  for (let index = 0; index < 6; index += 1) abandonLoginAttempt(ip);
  clearLoginFailures(ip);
});

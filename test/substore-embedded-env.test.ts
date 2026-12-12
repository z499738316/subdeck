import assert from 'node:assert/strict';
import test from 'node:test';

/*
 * B6a 返工：内嵌 Sub-Store 子进程环境最小化。
 * 第三方 bundle 只能拿到运行必需变量；管理员口令/可信代理密钥/Deck 数据目录与
 * 连接配置不得继承。这里只测纯函数，不启动真实子进程。
 */
const { buildEmbeddedSubStoreEnv } = await import('../src/infra/substore-embedded.js');

const BASE_ENV = {
  PATH: '/usr/bin:/bin',
  HOME: '/root',
  TMPDIR: '/tmp',
  TZ: 'Asia/Shanghai',
  LANG: 'C.UTF-8',
  NODE_ENV: 'development',
  SUB_STORE_LOG_LEVEL: 'info',
  ADMIN_PASSWORD: 'admin-secret-value',
  ADMIN_USERNAME: 'admin',
  PROXY_SECRET: 'proxy-secret-value',
  TRUST_PROXY: '127.0.0.1',
  COOKIE_DOMAIN: 'deck.example.test',
  SECRET_KEY_PATH: '/data/secret.key',
  DATA_DIR: '/data',
  SUBSTORE_API_URL: 'http://127.0.0.1:3100',
  SUBSTORE_EMBEDDED: 'true',
  NODE_OPTIONS: '--inspect',
  SUBDECK_REALTEST_DIR: '/tmp/real',
  SUB_DECK_HOLIDAY_SCHEDULER: '0',
  FEISHU_APP_SECRET: 'feishu-secret',
  AWS_SECRET_ACCESS_KEY: 'aws-secret',
  UNRELATED_VAR: 'ignored',
};

test('子进程环境白名单：不继承管理员口令/代理密钥/Deck 数据与连接配置', () => {
  const env = buildEmbeddedSubStoreEnv(BASE_ENV, {
    NODE_ENV: 'production',
    SUB_STORE_DOCKER: 'true',
    SUB_STORE_DATA_BASE_PATH: '/data/substore',
  });

  assert.equal(env.PATH, '/usr/bin:/bin');
  assert.equal(env.HOME, '/root');
  assert.equal(env.TMPDIR, '/tmp');
  assert.equal(env.TZ, 'Asia/Shanghai');
  assert.equal(env.LANG, 'C.UTF-8');
  assert.equal(env.NODE_ENV, 'production');
  assert.equal(env.SUB_STORE_LOG_LEVEL, 'info');
  assert.equal(env.SUB_STORE_DOCKER, 'true');
  assert.equal(env.SUB_STORE_DATA_BASE_PATH, '/data/substore');

  for (const key of [
    'ADMIN_PASSWORD',
    'ADMIN_USERNAME',
    'PROXY_SECRET',
    'TRUST_PROXY',
    'COOKIE_DOMAIN',
    'SECRET_KEY_PATH',
    'DATA_DIR',
    'SUBSTORE_API_URL',
    'SUBSTORE_EMBEDDED',
    'NODE_OPTIONS',
    'SUBDECK_REALTEST_DIR',
    'SUB_DECK_HOLIDAY_SCHEDULER',
    'FEISHU_APP_SECRET',
    'AWS_SECRET_ACCESS_KEY',
    'UNRELATED_VAR',
  ]) {
    assert.equal(Object.hasOwn(env, key), false, `${key} 不应传入子进程`);
  }
  const serialized = JSON.stringify(env);
  for (const secret of [
    'admin-secret-value',
    'proxy-secret-value',
    'feishu-secret',
    'aws-secret',
    '/data/secret.key',
  ]) {
    assert.equal(serialized.includes(secret), false, `环境值泄漏：${secret}`);
  }
});

test('子进程环境：未设置的可选变量不产生 undefined 键，覆盖值优先', () => {
  const env = buildEmbeddedSubStoreEnv(
    { PATH: '/usr/bin', SUB_STORE_A: 'base', NODE_ENV: 'test' },
    { SUB_STORE_A: 'override' },
  );
  assert.deepEqual(env, { PATH: '/usr/bin', SUB_STORE_A: 'override', NODE_ENV: 'test' });
});

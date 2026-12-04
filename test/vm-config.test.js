import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseQueueMax,
  parseVmUrl,
  readVmConfig,
  resetVmConfigForTest,
  getVmConfig,
} from '../src/modules/vm-metrics/config.js';

/*
 * VM 配置矩阵（AC-03/08）：VM_ENABLED=0 优先；空/非法 URL 禁用；
 * 只允许 http(s)、无 userinfo/query/hash/非根路径；队列上限非法值回落。
 */

test('parseQueueMax：正整数、非法/0/负数/小数回落 2000，超限钳制', () => {
  assert.equal(parseQueueMax(undefined), 2000);
  assert.equal(parseQueueMax('2000'), 2000);
  assert.equal(parseQueueMax('1'), 1);
  assert.equal(parseQueueMax('0'), 2000);
  assert.equal(parseQueueMax('-3'), 2000);
  assert.equal(parseQueueMax('1.5'), 2000);
  assert.equal(parseQueueMax('abc'), 2000);
  assert.equal(parseQueueMax(''), 2000);
  assert.equal(parseQueueMax('999999999'), 100000);
});

test('parseVmUrl：空值 disabled；只接受 http(s) 且无 userinfo/query/hash/路径', () => {
  assert.deepEqual(parseVmUrl(''), { ok: false, reason: 'disabled' });
  assert.deepEqual(parseVmUrl('   '), { ok: false, reason: 'disabled' });
  assert.deepEqual(parseVmUrl('http://127.0.0.1:8428'), {
    ok: true,
    baseUrl: 'http://127.0.0.1:8428',
  });
  assert.deepEqual(parseVmUrl('https://vm.internal:8428/'), {
    ok: true,
    baseUrl: 'https://vm.internal:8428',
  });
  for (const bad of [
    'ftp://127.0.0.1:8428',
    'file:///etc/passwd',
    'gopher://127.0.0.1',
    'javascript:alert(1)',
    'not-a-url',
    'http://user:pass@127.0.0.1:8428',
    'http://127.0.0.1:8428@evil.example',
    'http://127.0.0.1:8428/vm',
    'http://127.0.0.1:8428/?a=1',
    'http://127.0.0.1:8428/#x',
  ]) {
    assert.equal(parseVmUrl(bad).ok, false, bad);
  }
});

test('readVmConfig：启用 0 优先于任意 URL；空 URL 禁用；默认值齐全', () => {
  assert.deepEqual(readVmConfig({ VM_ENABLED: '0', VM_URL: 'http://127.0.0.1:8428' }), {
    enabled: false,
    reason: 'disabled',
  });
  assert.deepEqual(readVmConfig({ VM_URL: '' }), { enabled: false, reason: 'disabled' });
  assert.deepEqual(readVmConfig({}), { enabled: false, reason: 'disabled' });
  const enabled = readVmConfig({ VM_URL: 'http://127.0.0.1:8428', VM_QUEUE_MAX: '77' });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.baseUrl, 'http://127.0.0.1:8428');
  assert.equal(enabled.loopback, true);
  assert.equal(enabled.queueMax, 77);
  assert.equal(enabled.writeTimeoutMs, 2000);
  assert.equal(enabled.backoffMs, 5000);
  assert.equal(enabled.queryTimeoutMs, 3000);
  assert.equal(enabled.responseLimitBytes, 4 * 1024 * 1024);
  const remote = readVmConfig({ VM_URL: 'https://vm.example:8428' });
  assert.equal(remote.enabled, true);
  assert.equal(remote.loopback, false);
});

test('getVmConfig 缓存与 reset；非法 URL 不影响进程', () => {
  resetVmConfigForTest();
  const saved = {
    enabled: process.env.VM_ENABLED,
    url: process.env.VM_URL,
    queue: process.env.VM_QUEUE_MAX,
  };
  const restore = (key, value) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  try {
    process.env.VM_ENABLED = '1';
    process.env.VM_URL = 'http://127.0.0.1:8428';
    delete process.env.VM_QUEUE_MAX;
    const first = getVmConfig();
    assert.equal(first.enabled, true);
    process.env.VM_URL = 'ftp://bad';
    assert.equal(getVmConfig(), first, '进程内缓存不因环境变化而重读');
    resetVmConfigForTest();
    assert.equal(getVmConfig().enabled, false);
  } finally {
    restore('VM_ENABLED', saved.enabled);
    restore('VM_URL', saved.url);
    restore('VM_QUEUE_MAX', saved.queue);
    resetVmConfigForTest();
  }
});

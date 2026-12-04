import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseLatencyOffset,
  parseQueueMax,
  parseVmUrl,
  readVmConfig,
  resetVmConfigForTest,
  getVmConfig,
} from '../src/modules/vm-metrics/config.js';

/*
 * VM 配置矩阵（AC-01/AC-03）：VM_ENABLED=0 优先；空/非法/非 loopback URL 禁用；
 * 只允许 http + loopback（127.0.0.1/localhost/[::1]）、无 userinfo/query/hash；
 * VM_LATENCY_OFFSET 默认 10s、1–300 秒、非法值回退；队列上限非法值回落。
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

test('parseLatencyOffset：默认 10、合法 5s/30s/1m/5m、非法值回退且 valid=false', () => {
  assert.deepEqual(parseLatencyOffset(undefined), { seconds: 10, valid: true });
  assert.deepEqual(parseLatencyOffset(''), { seconds: 10, valid: true });
  assert.deepEqual(parseLatencyOffset('   '), { seconds: 10, valid: true });
  assert.deepEqual(parseLatencyOffset('\t\n'), { seconds: 10, valid: true });
  assert.deepEqual(parseLatencyOffset('5s'), { seconds: 5, valid: true });
  assert.deepEqual(parseLatencyOffset('30s'), { seconds: 30, valid: true });
  assert.deepEqual(parseLatencyOffset(' 30s'), { seconds: 30, valid: true });
  assert.deepEqual(parseLatencyOffset('30s '), { seconds: 30, valid: true });
  assert.deepEqual(parseLatencyOffset('\t1m\t'), { seconds: 60, valid: true });
  assert.deepEqual(parseLatencyOffset('\r\n 5s \r\n'), { seconds: 5, valid: true });
  assert.deepEqual(parseLatencyOffset(' 5m '), { seconds: 300, valid: true });
  assert.deepEqual(parseLatencyOffset('1m'), { seconds: 60, valid: true });
  assert.deepEqual(parseLatencyOffset('5m'), { seconds: 300, valid: true });
  assert.deepEqual(parseLatencyOffset('1s'), { seconds: 1, valid: true });
  for (const bad of [
    'abc',
    ' abc ',
    '10',
    '0s',
    '-5s',
    '1.5s',
    '500ms',
    '301s',
    ' 301s ',
    '1h',
    '30 s',
    ' 30 s ',
    '5 m',
    '1M',
  ]) {
    assert.deepEqual(parseLatencyOffset(bad), { seconds: 10, valid: false }, bad);
  }
});

test('parseVmUrl：空值 disabled；只接受 http + loopback、无 userinfo/query/hash/路径', () => {
  assert.deepEqual(parseVmUrl(''), { ok: false, reason: 'disabled' });
  assert.deepEqual(parseVmUrl('   '), { ok: false, reason: 'disabled' });
  for (const good of [
    'http://127.0.0.1:8428',
    'http://127.0.0.1',
    'http://localhost:8428',
    'http://localhost',
    'http://[::1]:8428',
    'http://[::1]',
    'http://127.0.0.1:8428/',
  ]) {
    assert.equal(parseVmUrl(good).ok, true, good);
  }
  for (const remote of [
    'http://192.168.1.10:8428',
    'https://vm.example.com',
    'http://0.0.0.0:8428',
    'http://127.0.0.2:8428',
    'http://vm.internal:8428/',
  ]) {
    assert.deepEqual(parseVmUrl(remote), { ok: false, reason: 'non_loopback' }, remote);
  }
  for (const bad of [
    'https://localhost:8428',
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
    assert.deepEqual(parseVmUrl(bad), { ok: false, reason: 'invalid_url' }, bad);
  }
});

test('readVmConfig：启用 0 优先于任意 URL；空/非 loopback 禁用；延迟与默认值齐全', () => {
  assert.deepEqual(readVmConfig({ VM_ENABLED: '0', VM_URL: 'http://127.0.0.1:8428' }), {
    enabled: false,
    reason: 'disabled',
    latencyOffsetSeconds: 10,
  });
  assert.deepEqual(readVmConfig({ VM_URL: '' }), {
    enabled: false,
    reason: 'disabled',
    latencyOffsetSeconds: 10,
  });
  assert.deepEqual(readVmConfig({}), {
    enabled: false,
    reason: 'disabled',
    latencyOffsetSeconds: 10,
  });
  const enabled = readVmConfig({ VM_URL: 'http://127.0.0.1:8428', VM_QUEUE_MAX: '77' });
  assert.equal(enabled.enabled, true);
  assert.equal(enabled.baseUrl, 'http://127.0.0.1:8428');
  assert.equal(enabled.loopback, true);
  assert.equal(enabled.latencyOffsetSeconds, 10);
  assert.equal(enabled.queueMax, 77);
  assert.equal(enabled.writeTimeoutMs, 2000);
  assert.equal(enabled.backoffMs, 5000);
  assert.equal(enabled.queryTimeoutMs, 3000);
  assert.equal(enabled.responseLimitBytes, 4 * 1024 * 1024);
  const remote = readVmConfig({ VM_URL: 'https://vm.example:8428' });
  assert.deepEqual(remote, {
    enabled: false,
    reason: 'non_loopback',
    latencyOffsetSeconds: 10,
  });
  const configured = readVmConfig({
    VM_URL: 'http://localhost:8428',
    VM_LATENCY_OFFSET: '1m',
  });
  assert.equal(configured.enabled, true);
  assert.equal(configured.latencyOffsetSeconds, 60);
  const spaced = readVmConfig({
    VM_URL: 'http://localhost:8428',
    VM_LATENCY_OFFSET: ' 1m ',
  });
  assert.equal(spaced.latencyOffsetSeconds, 60);
  const blank = readVmConfig({ VM_URL: 'http://localhost:8428', VM_LATENCY_OFFSET: ' \t\n ' });
  assert.equal(blank.latencyOffsetSeconds, 10);
  const badLatency = readVmConfig({ VM_URL: '', VM_LATENCY_OFFSET: 'abc' });
  assert.equal(badLatency.latencyOffsetSeconds, 10);
});

test('getVmConfig 缓存与 reset；非 loopback/非法延迟只记类别、不打印地址或原始值', () => {
  const lines = [];
  const originalWrite = process.stdout.write;
  const saved = {
    enabled: process.env.VM_ENABLED,
    url: process.env.VM_URL,
    latency: process.env.VM_LATENCY_OFFSET,
    queue: process.env.VM_QUEUE_MAX,
  };
  const restore = (key, value) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  process.stdout.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    resetVmConfigForTest();
    process.env.VM_ENABLED = '1';
    process.env.VM_URL = 'http://127.0.0.1:8428';
    delete process.env.VM_QUEUE_MAX;
    delete process.env.VM_LATENCY_OFFSET;
    const first = getVmConfig();
    assert.equal(first.enabled, true);
    process.env.VM_URL = 'ftp://bad';
    assert.equal(getVmConfig(), first, '进程内缓存不因环境变化而重读');
    resetVmConfigForTest();
    process.env.VM_URL = 'http://127.0.0.1:8428';
    process.env.VM_LATENCY_OFFSET = ' 30s ';
    const spaced = getVmConfig();
    assert.equal(spaced.latencyOffsetSeconds, 30, '两端空白 trim 后生效');
    assert.doesNotMatch(lines.join(''), /invalid_latency_offset/, '合法空白值不记非法日志');
    resetVmConfigForTest();
    process.env.VM_URL = 'http://10.1.2.3:8428';
    process.env.VM_LATENCY_OFFSET = 'abc';
    const remote = getVmConfig();
    assert.equal(remote.enabled, false);
    assert.equal(remote.reason, 'non_loopback');
    assert.equal(remote.latencyOffsetSeconds, 10);
    const output = lines.join('');
    assert.match(output, /non_loopback/);
    assert.match(output, /invalid_latency_offset/);
    assert.doesNotMatch(output, /10\.1\.2\.3/);
    assert.doesNotMatch(output, /abc/);
    resetVmConfigForTest();
    process.env.VM_URL = 'ftp://bad';
    delete process.env.VM_LATENCY_OFFSET;
    assert.equal(getVmConfig().enabled, false);
  } finally {
    process.stdout.write = originalWrite;
    restore('VM_ENABLED', saved.enabled);
    restore('VM_URL', saved.url);
    restore('VM_LATENCY_OFFSET', saved.latency);
    restore('VM_QUEUE_MAX', saved.queue);
    resetVmConfigForTest();
  }
});

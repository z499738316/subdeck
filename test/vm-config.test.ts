import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseLatencyOffset,
  parseQueueMax,
  parseVmEnabled,
  parseVmUrl,
  readVmConfig,
  resetVmConfigForTest,
  getVmConfig,
} from '../src/modules/vm-metrics/config.js';

/*
 * VM 配置矩阵（AC-01/AC-03/AC-06/AC-08）：VM_ENABLED 先 ASCII trim、仅 1/0 有效；
 * 空/非法/非 loopback URL 禁用；只允许 http + loopback（127.0.0.1/localhost/[::1]）、
 * 无 userinfo/query/hash；VM_LATENCY_OFFSET 默认 10s、1–300 秒、两端只 trim ASCII
 * 空白（NBSP/全角空格/BOM 等按非法回退）、非法值回退；队列上限非法值回落。
 */

const NBSP = '\u00a0';
const IDEOGRAPHIC_SPACE = '\u3000';
const BOM = '\ufeff';
const FIGURE_SPACE = '\u2007';
const NARROW_NBSP = '\u202f';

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

test('AC-06 parseLatencyOffset：仅 ASCII 空白可 trim，非 ASCII 空白按非法回退 10', () => {
  // ASCII 空白（含垂直制表/换页）：与 2.10.1 一致，trim 后合法值生效。
  for (const [raw, seconds, valid] of [
    [' 30s', 30, true],
    ['30s ', 30, true],
    [`\t1m\t`, 60, true],
    [`\r\n 5s \r\n`, 5, true],
    [`\v1m\f`, 60, true],
    ['\t\v\f\r\n ', 10, true],
  ]) {
    assert.deepEqual(parseLatencyOffset(raw), { seconds, valid }, JSON.stringify(raw));
  }
  // 非 ASCII 空白不 trim：即使包围合法值也按非法回退 10（与 shell 一致）。
  const nonAscii = [
    `${NBSP}30s`,
    `30s${NBSP}`,
    `${IDEOGRAPHIC_SPACE}30s`,
    `30s${IDEOGRAPHIC_SPACE}`,
    `${BOM}30s`,
    `30s${BOM}`,
    `${FIGURE_SPACE}30s`,
    `30s${FIGURE_SPACE}`,
    `${NARROW_NBSP}30s`,
    ` ${NBSP}30s `,
    `${NBSP}`,
    `${IDEOGRAPHIC_SPACE}`,
    `${BOM}`,
    `${NBSP}1m${NBSP}`,
    `30 s${NBSP}`,
  ];
  for (const raw of nonAscii) {
    assert.deepEqual(parseLatencyOffset(raw), { seconds: 10, valid: false }, JSON.stringify(raw));
  }
});

test('AC-08 parseVmEnabled：ASCII trim 后仅 1/0 有效，空/非法按默认启用且 valid=false', () => {
  assert.deepEqual(parseVmEnabled(undefined), { enabled: true, valid: true });
  assert.deepEqual(parseVmEnabled(null), { enabled: true, valid: true });
  for (const raw of ['1', ' 1 ', '\t1\r\n', '\v1\f']) {
    assert.deepEqual(parseVmEnabled(raw), { enabled: true, valid: true }, JSON.stringify(raw));
  }
  for (const raw of ['0', ' 0 ', '\t0\n', '\v0\f']) {
    assert.deepEqual(parseVmEnabled(raw), { enabled: false, valid: true }, JSON.stringify(raw));
  }
  for (const raw of [
    '',
    '   ',
    '\t\n',
    'false',
    'true',
    '00',
    '2',
    `${NBSP}0`,
    `0${NBSP}`,
    `${IDEOGRAPHIC_SPACE}1${IDEOGRAPHIC_SPACE}`,
    `${BOM}0`,
  ]) {
    assert.deepEqual(parseVmEnabled(raw), { enabled: true, valid: false }, JSON.stringify(raw));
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
    'http://192.0.2.10:8428',
    'https://vm.example.com',
    'http://0.0.0.0:8428',
    'http://127.0.0.2:8428',
    'http://vm.example.com:8428/',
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

test('AC-06/AC-08 readVmConfig：ASCII 空白 trim、非 ASCII 空白回退，VM_ENABLED 仅 1/0 有效', () => {
  // AC-06：非 ASCII 空白不 trim，应用侧同样回退 10；ASCII 空白回归不变。
  for (const raw of [`${NBSP}1m`, `1m${NBSP}`, `${IDEOGRAPHIC_SPACE}1m`, `${BOM}1m`]) {
    const nonAscii = readVmConfig({
      VM_URL: 'http://localhost:8428',
      VM_LATENCY_OFFSET: raw,
    });
    assert.equal(nonAscii.latencyOffsetSeconds, 10, JSON.stringify(raw));
  }
  const asciiTrimmed = readVmConfig({
    VM_URL: 'http://localhost:8428',
    VM_LATENCY_OFFSET: '\v1m\f',
  });
  assert.equal(asciiTrimmed.latencyOffsetSeconds, 60);
  // AC-08：ASCII trim 后仅 1/0 有效；" 0 " 禁用，空/非法按默认启用。
  for (const raw of [' 0 ', '\t0\n', '0']) {
    const disabled = readVmConfig({ VM_URL: 'http://127.0.0.1:8428', VM_ENABLED: raw });
    assert.equal(disabled.enabled, false, JSON.stringify(raw));
    assert.equal(disabled.reason, 'disabled');
  }
  for (const raw of ['1', ' 1 ', '\t1\r\n']) {
    const on = readVmConfig({ VM_URL: 'http://127.0.0.1:8428', VM_ENABLED: raw });
    assert.equal(on.enabled, true, JSON.stringify(raw));
  }
  for (const raw of [
    '',
    '   ',
    '\t\n',
    'false',
    'true',
    '00',
    '2',
    `${NBSP}0`,
    `${IDEOGRAPHIC_SPACE}1${IDEOGRAPHIC_SPACE}`,
  ]) {
    const fallback = readVmConfig({ VM_URL: 'http://127.0.0.1:8428', VM_ENABLED: raw });
    assert.equal(fallback.enabled, true, `非法值按默认启用：${JSON.stringify(raw)}`);
  }
});

test('getVmConfig：VM_ENABLED 仅 1/0 有效，空/非法只记类别、不打印原值', () => {
  const lines: string[] = [];
  const originalWrite = process.stdout.write;
  const saved = {
    enabled: process.env.VM_ENABLED,
    url: process.env.VM_URL,
  };
  const restore = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  process.stdout.write = (chunk) => {
    lines.push(String(chunk));
    return true;
  };
  try {
    resetVmConfigForTest();
    process.env.VM_URL = 'http://127.0.0.1:8428';
    process.env.VM_ENABLED = ' 0 ';
    assert.equal(getVmConfig().enabled, false, '" 0 " 与 shell 一致禁用');
    assert.doesNotMatch(lines.join(''), /invalid_vm_enabled/, '合法 0 不记非法日志');

    lines.length = 0;
    resetVmConfigForTest();
    process.env.VM_ENABLED = 'bogus-flag';
    assert.equal(getVmConfig().enabled, true, '非法值按默认启用');
    assert.match(lines.join(''), /invalid_vm_enabled/);
    assert.doesNotMatch(lines.join(''), /bogus-flag/, '不打印 VM_ENABLED 原值');

    lines.length = 0;
    resetVmConfigForTest();
    process.env.VM_ENABLED = `${NBSP}0`;
    assert.equal(getVmConfig().enabled, true, '非 ASCII 空白不被当作 0');
    assert.match(lines.join(''), /invalid_vm_enabled/);
    assert.doesNotMatch(lines.join(''), new RegExp(NBSP), '不打印非 ASCII 空白原值');
  } finally {
    process.stdout.write = originalWrite;
    restore('VM_ENABLED', saved.enabled);
    restore('VM_URL', saved.url);
    resetVmConfigForTest();
  }
});

test('getVmConfig 缓存与 reset；非 loopback/非法延迟只记类别、不打印地址或原始值', () => {
  const lines: string[] = [];
  const originalWrite = process.stdout.write;
  const saved = {
    enabled: process.env.VM_ENABLED,
    url: process.env.VM_URL,
    latency: process.env.VM_LATENCY_OFFSET,
    queue: process.env.VM_QUEUE_MAX,
  };
  const restore = (key: string, value: string | undefined) => {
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
    process.env.VM_URL = 'http://198.51.100.123:8428';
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
    process.env.VM_ENABLED = '1';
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

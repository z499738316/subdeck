import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HOST_METRICS,
  SERVICE_METRICS,
  buildHostSamples,
  buildServiceSamples,
  escapeLabelValue,
  formatSample,
} from '../src/modules/vm-metrics/prometheus.js';

/*
 * Prometheus 文本格式单测（AC-01/02/08 的纯函数层）：
 * 转义顺序、白名单指标、可选值缺失不写、0 是有效值、时间戳毫秒、失败探测不写延迟。
 */

const HOST = { id: 7, name: 'host-a', group_name: 'grp' };
const TS = 1_799_000_000;

function hostPayload(overrides = {}) {
  return {
    ts: TS,
    sample: {
      cpuPct: 12.5,
      load1: 0.5,
      load5: 0.6,
      load15: 0.7,
      memTotalBytes: 1000,
      memUsedBytes: 400,
      diskTotalBytes: 2000,
      diskUsedBytes: 500,
      netRxTotalBytes: 100000,
      netTxTotalBytes: 200000,
      uptimeSeconds: 3600,
    },
    snapshot: { latencyMs: 12, packetLossPct: 0 },
    ...overrides,
  };
}

test('escapeLabelValue：反斜杠→引号→换行，顺序固定且无裸换行', () => {
  assert.equal(escapeLabelValue('a\\b'), 'a\\\\b');
  assert.equal(escapeLabelValue('a"b'), 'a\\"b');
  assert.equal(escapeLabelValue('a\nb'), 'a\\nb');
  assert.equal(escapeLabelValue('a\r\nb'), 'a\\nb');
  assert.equal(escapeLabelValue('a\rb'), 'a\\nb');
  assert.equal(escapeLabelValue(''), '');
  assert.equal(escapeLabelValue(undefined), '');
  assert.equal(escapeLabelValue('中文🙂'), '中文🙂');
  const escaped = escapeLabelValue('back\\slash"quote\nline');
  assert.equal(escaped, 'back\\\\slash\\"quote\\nline');
  assert.ok(!escaped.includes('\n'));
});

test('formatSample：标签转义、空分组、有限数值与整数毫秒', () => {
  const line = formatSample('m', { a: 'x"y', group: '' }, 1.5, 1000);
  assert.equal(line, 'm{a="x\\"y",group=""} 1.5 1000');
  assert.equal(formatSample('m', {}, Number.NaN, 1000), null);
  assert.equal(formatSample('m', {}, Infinity, 1000), null);
  assert.equal(formatSample('m', {}, 1, 1000.5), null);
  assert.equal(formatSample('', {}, 1, 1000), null);
});

test('buildHostSamples：全字段 14 个指标，时间戳用上报 ts，up 恒为 1', () => {
  const lines = buildHostSamples(HOST, hostPayload());
  assert.equal(lines.length, 14);
  const names = lines.map((line) => line.slice(0, line.indexOf('{')));
  assert.deepEqual(names.sort(), Object.values(HOST_METRICS).sort());
  for (const line of lines) {
    assert.match(line, /^[a-z0-9_]+(\{[^}]*\})? -?\d+(\.\d+)? \d+$/);
    assert.ok(line.endsWith(` ${TS * 1000}`), `时间戳必须是 ts*1000：${line}`);
    assert.ok(line.includes('host_id="7"'));
    assert.ok(line.includes('host_name="host-a"'));
    assert.ok(line.includes('group="grp"'));
  }
  assert.ok(lines.some((line) => line.startsWith(`${HOST_METRICS.up}{`) && line.includes(' 1 ')));
  assert.ok(!lines.some((line) => line.startsWith(`${HOST_METRICS.up}{`) && line.includes(' 0 ')));
});

test('buildHostSamples：可选字段缺失不写；0 是有效值；NaN/Infinity 跳过', () => {
  const missing = buildHostSamples(HOST, hostPayload({ snapshot: {} }));
  assert.equal(missing.length, 12);
  assert.ok(!missing.some((line) => line.startsWith(HOST_METRICS.latency)));
  assert.ok(!missing.some((line) => line.startsWith(HOST_METRICS.packetLoss)));

  const zero = buildHostSamples(
    HOST,
    hostPayload({ snapshot: { latencyMs: 0, packetLossPct: 0 } }),
  );
  assert.ok(zero.some((line) => line.startsWith(HOST_METRICS.latency) && line.includes(' 0 ')));
  assert.ok(zero.some((line) => line.startsWith(HOST_METRICS.packetLoss) && line.includes(' 0 ')));

  const invalid = buildHostSamples(
    HOST,
    hostPayload({ snapshot: { latencyMs: Number.NaN, packetLossPct: Infinity } }),
  );
  assert.equal(invalid.length, 12);
  assert.ok(!invalid.some((line) => line.includes('NaN') || line.includes('Infinity')));
});

test('buildHostSamples：名称含反斜杠/引号时行格式不破坏、可还原', () => {
  const lines = buildHostSamples({ id: 1, name: 'a\\b"c', group_name: '' }, hostPayload());
  assert.equal(lines.length, 14);
  const cpu = lines.find((line) => line.startsWith(HOST_METRICS.cpu));
  assert.ok(cpu);
  assert.ok(cpu.includes('host_name="a\\\\b\\"c"'));
  assert.equal(cpu.split('\n').length, 1);
  const quotes = cpu.match(/"/g);
  assert.ok(quotes);
  assert.equal(quotes.length, 7);
});

type ServiceResult = {
  ok: boolean;
  responseMs: number | null;
  httpStatus: number;
  certExpiresAt: string | null;
};

function serviceResult(overrides: Partial<ServiceResult> = {}): ServiceResult {
  return { ok: true, responseMs: 23, httpStatus: 200, certExpiresAt: null, ...overrides };
}

test('buildServiceSamples：成功 up=1/延迟/HTTP 状态；标签用 name', () => {
  const lines = buildServiceSamples(
    { id: 3, name: 'svc', group_name: 'g', type: 'http' },
    serviceResult(),
    '2026-12-04T01:00:00.000Z',
  );
  assert.equal(lines.length, 3);
  assert.ok(lines.some((line) => line.startsWith(SERVICE_METRICS.up) && line.includes(' 1 ')));
  assert.ok(
    lines.some((line) => line.startsWith(SERVICE_METRICS.latency) && line.includes(' 23 ')),
  );
  assert.ok(
    lines.some((line) => line.startsWith(SERVICE_METRICS.httpStatus) && line.includes(' 200 ')),
  );
  assert.ok(lines.every((line) => line.includes('monitor_id="3"') && line.includes('name="svc"')));
  assert.ok(lines.every((line) => line.endsWith(` ${Date.parse('2026-12-04T01:00:00.000Z')}`)));
});

test('buildServiceSamples：失败写 up=0；有实际状态码写状态；超时不写延迟/状态', () => {
  const mismatch = buildServiceSamples(
    { id: 3, name: 'svc', group_name: '', type: 'http' },
    serviceResult({ ok: false, responseMs: 8, httpStatus: 500 }),
    '2026-12-04T01:00:00.000Z',
  );
  assert.equal(mismatch.length, 2);
  assert.ok(mismatch.some((line) => line.startsWith(SERVICE_METRICS.up) && line.includes(' 0 ')));
  assert.ok(mismatch.some((line) => line.startsWith(SERVICE_METRICS.httpStatus)));
  assert.ok(!mismatch.some((line) => line.startsWith(SERVICE_METRICS.latency)));

  const timeout = buildServiceSamples(
    { id: 4, name: 'svc', group_name: '' },
    serviceResult({ ok: false, responseMs: null, httpStatus: 0 }),
    '2026-12-04T01:00:00.000Z',
  );
  assert.equal(timeout.length, 1);
  assert.ok(!timeout.some((line) => line.startsWith(SERVICE_METRICS.httpStatus)));
});

test('buildServiceSamples：非 HTTP 不写状态码；HTTPS 证书换算 Unix 秒', () => {
  const tcp = buildServiceSamples(
    { id: 5, name: 'tcp', group_name: '', type: 'tcp' },
    serviceResult({ httpStatus: 200 }),
    '2026-12-04T01:00:00.000Z',
  );
  assert.ok(!tcp.some((line) => line.startsWith(SERVICE_METRICS.httpStatus)));

  const https = buildServiceSamples(
    { id: 6, name: 'tls', group_name: '', type: 'http' },
    serviceResult({ certExpiresAt: '2027-01-01T00:00:00.000Z' }),
    '2026-12-04T01:00:00.000Z',
  );
  const cert = https.find((line) => line.startsWith(SERVICE_METRICS.certExpires));
  assert.ok(cert);
  assert.ok(cert.includes(` ${Date.parse('2027-01-01T00:00:00.000Z') / 1000} `));
});

test('buildServiceSamples：非法 checked_at 不产生任何行', () => {
  assert.deepEqual(
    buildServiceSamples({ id: 1, name: 'x', group_name: '' }, serviceResult(), 'bad'),
    [],
  );
});

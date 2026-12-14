import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';
import { buildReportPayload, startHostsWorld } from './helpers/monitor-hosts-world.ts';
import { startRealVm, waitForValue } from './helpers/vm-real.ts';

type StartWorldOptions = { env?: Record<string, string>; providedDataDir?: string };
type WorldRequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: string | Buffer;
  headers?: Record<string, string>;
  auth?: boolean;
};
type MetricsSeries = { metric: string; points: Array<[number, number]> };
type WorldData = {
  id: number;
  token: string;
  enabled: boolean;
  range: string;
  step: number;
  latencyOffsetSeconds: number;
  series: MetricsSeries[];
};
type WorldError = { code: string; message: string; fieldErrors: unknown[] };
type WorldResponse = {
  status: number;
  headers: Record<string, string>;
  buffer: Buffer;
  text: string;
  body: { data: WorldData; error: WorldError };
};
type World = {
  request: (pathname: string, options?: WorldRequestOptions) => Promise<WorldResponse>;
  run: (sql: string, params?: Array<string | number>) => unknown;
  getLog: () => string;
  dispose: () => Promise<void>;
};
type SharedState = { world: World; hostId: number; body: WorldData | null };

// 3.0 空库不自动生成 secret.key（B4 口径）：主机创建/凭据加解密需要显式 key。
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-vm-api-key-'));
const keyFile = path.join(keyDir, 'secret.key');
generateSecretKey(keyFile);
function startWorld(options: StartWorldOptions = {}): Promise<World> {
  return startHostsWorld({
    ...options,
    env: { SECRET_KEY_PATH: keyFile, ...(options.env || {}) },
  });
}

/*
 * 查询 API 契约（AC-04）：真实 server + 真实 VM。
 * 200 结构/无标签、range/step 边界、401/404、enabled:false、503、10s 缓存。
 */
const vm = await startRealVm({ latencyOffset: '0s', retention: '1d' });
let vmStopped = false;
async function stopVmOnce() {
  if (!vmStopped) {
    vmStopped = true;
    await vm?.stop();
  }
}
test.after(stopVmOnce);

if (!vm) {
  test('查询 API VM 集成', (t) =>
    t.skip('真实 VictoriaMetrics 不可用：设置 VM_TEST_BINARY 或本地镜像'));
}

const RELAXED = { VM_ENABLED: '1', VM_QUEUE_MAX: '500' };
let shared: SharedState;

test.before(async () => {
  if (!vm) return;
  const world = await startWorld({ env: { ...RELAXED, VM_URL: vm.url } });
  shared = { world, hostId: 0, body: null };
  const created = await world.request('/api/v1/hosts', {
    method: 'POST',
    body: { name: 'T2VM-API', group: 'G' },
  });
  shared.hostId = created.body.data.id;
  const token = await world.request(`/api/v1/hosts/${shared.hostId}/secrets/token/reveal`, {
    method: 'POST',
    body: {},
  });
  const bearer = { authorization: `Bearer ${token.body.data.token}` };
  const ts1 = Math.floor(Date.now() / 1000) - 300;
  const first = await world.request('/api/v1/host/report', {
    method: 'POST',
    body: buildReportPayload({
      ts: ts1,
      cpu_pct: 10,
      net_rx_total_bytes: 1000,
      net_tx_total_bytes: 2000,
    }),
    headers: bearer,
  });
  assert.equal(first.status, 200, first.text);
  world.run('UPDATE hosts SET last_seen_ms = 0 WHERE id = ?', [shared.hostId]);
  const second = await world.request('/api/v1/host/report', {
    method: 'POST',
    body: buildReportPayload({
      ts: ts1 + 60,
      cpu_pct: 20,
      net_rx_total_bytes: 7000,
      net_tx_total_bytes: 5000,
    }),
    headers: bearer,
  });
  assert.equal(second.status, 200, second.text);
  await waitForValue(
    async () => {
      const response = await world.request(`/api/v1/hosts/${shared.hostId}/metrics?range=1h`);
      const bodyData = response.body?.data;
      shared.body = bodyData;
      return response.status === 200 && bodyData !== undefined && bodyData.series.length > 0
        ? bodyData
        : null;
    },
    { label: '查询 API 可见' },
  );
});

test.after(async () => {
  await shared.world?.dispose();
  fs.rmSync(keyDir, { recursive: true, force: true });
});

test('AC-04 主机指标：200 结构、序列派生、无标签、延迟秒数默认 10', () => {
  const body = shared.body;
  assert.ok(body);
  assert.equal(body.enabled, true);
  assert.equal(body.range, '1h');
  assert.equal(body.step, 60);
  assert.equal(body.latencyOffsetSeconds, 10, 'VM_LATENCY_OFFSET 未设置时默认 10');
  const metrics = body.series.map((item) => item.metric);
  assert.ok(metrics.includes('subdeck_host_cpu_percent'));
  assert.ok(metrics.includes('subdeck_host_up'));
  assert.ok(metrics.includes('subdeck_host_network_receive_bytes_per_second'));
  assert.ok(metrics.includes('subdeck_host_network_transmit_bytes_per_second'));
  assert.ok(!metrics.includes('subdeck_host_network_receive_bytes_total'), '不返回累计值');
  for (const item of body.series) {
    assert.deepEqual(Object.keys(item).sort(), ['metric', 'points']);
    for (const [at, value] of item.points) {
      assert.ok(Number.isSafeInteger(at) && at > 0, 'Unix 秒');
      assert.ok(Number.isFinite(value), '有限数');
    }
  }
  assert.ok(!JSON.stringify(body).includes('host_name'), '不返回标签');
  assert.ok(!JSON.stringify(body).includes('host_id'), '不返回标签');
  const rate = body.series.find(
    (item) => item.metric === 'subdeck_host_network_receive_bytes_per_second',
  );
  assert.ok(rate);
  assert.ok(
    rate.points.some(([, value]) => value > 0 && value < 1000),
    `网络速率应为正 B/s 且无异常尖峰：${JSON.stringify(rate.points)}`,
  );
});

test('AC-04 参数边界：step 提升/回显与 400 错误码', async () => {
  assert.ok(vm);
  const world = shared.world;
  const id = shared.hostId;
  const elevated = await world.request(`/api/v1/hosts/${id}/metrics?range=30d&step=60`);
  assert.equal(elevated.status, 200);
  assert.equal(elevated.body.data.step, 2592);
  assert.ok(elevated.body.data.series.every((item) => item.points.length <= 1001));
  assert.ok(
    elevated.body.data.series.some((item) => item.metric === 'subdeck_host_cpu_percent'),
    '30d 长 range 不应为空（VM 结果缓存缺陷回归）',
  );
  for (const [search, code] of [
    ['range=2h', 'validation_failed'],
    ['step=29', 'validation_failed'],
    ['step=abc', 'validation_failed'],
  ]) {
    const bad = await world.request(`/api/v1/hosts/${id}/metrics?${search}`);
    assert.equal(bad.status, 422, search);
    assert.equal(bad.body.error.code, code, search);
  }
});

test('AC-04 鉴权与对象存在性：401 先于 404；no-store', async () => {
  assert.ok(vm);
  const world = shared.world;
  const id = shared.hostId;
  const unauth = await world.request(`/api/v1/hosts/${id}/metrics`, { auth: false });
  assert.equal(unauth.status, 401);
  const unauthUnknown = await world.request('/api/v1/hosts/99999/metrics', { auth: false });
  assert.equal(unauthUnknown.status, 401, '鉴权先于存在性');
  const missing = await world.request('/api/v1/hosts/99999/metrics');
  assert.equal(missing.status, 404);
  const noStore = await world.request(`/api/v1/hosts/${id}/metrics?range=1h`);
  assert.equal(noStore.headers['cache-control'], 'no-store');
});

function privateIpv4() {
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries || []) {
      if (entry.family === 'IPv4' && !entry.internal) return entry.address;
    }
  }
  return '';
}

test('AC-03 非 loopback VM_URL：集成禁用、零连接、不回显地址', async (t) => {
  const address = privateIpv4();
  if (!address) return t.skip('本机没有可绑定的非 loopback IPv4');
  let hits = 0;
  const remote = net.createServer((socket) => {
    hits += 1;
    socket.destroy();
  });
  await new Promise<void>((resolve, reject) => {
    remote.once('error', reject);
    remote.listen(0, address, resolve);
  });
  const port = (remote.address() as AddressInfo).port;
  t.after(() => remote.close());
  const world = await startWorld({
    env: { VM_ENABLED: '1', VM_URL: `http://${address}:${port}` },
  });
  t.after(() => world.dispose());
  const host = await world.request('/api/v1/hosts', {
    method: 'POST',
    body: { name: 'T2VM-NON-LOOPBACK' },
  });
  const response = await world.request(`/api/v1/hosts/${host.body.data.id}/metrics?range=1h`);
  assert.equal(response.status, 200);
  assert.equal(response.body.data.enabled, false);
  assert.equal(response.body.data.latencyOffsetSeconds, 10);
  assert.deepEqual(response.body.data.series, []);
  assert.equal(hits, 0, '不得向非 loopback 地址发起请求');
  assert.ok(!response.text.includes(address), '响应不回显 VM 地址');
  assert.ok(!world.getLog().includes(address), '日志不回显 VM 地址');
});

test('AC-04 服务指标 API：未知 id 与参数校验顺序', async (t) => {
  if (!vm) return;
  const world = await startWorld({ env: { ...RELAXED, VM_URL: vm.url } });
  t.after(() => world.dispose());
  const missing = await world.request('/api/v1/monitors/99999/metrics?range=1h');
  assert.equal(missing.status, 404);
  const badRange = await world.request('/api/v1/monitors/99999/metrics?range=30d&step=99999');
  assert.equal(badRange.status, 404, '对象存在性先于参数校验');
});

test('AC-04 enabled:false：200 且不访问 VM，仍返回生效延迟秒数', async (t) => {
  const disabled = await startWorld({
    env: { VM_ENABLED: '0', VM_URL: 'http://127.0.0.1:1', VM_LATENCY_OFFSET: '30s' },
  });
  t.after(() => disabled.dispose());
  const host = await disabled.request('/api/v1/hosts', {
    method: 'POST',
    body: { name: 'T2VM-DISABLED' },
  });
  const off = await disabled.request(`/api/v1/hosts/${host.body.data.id}/metrics?range=1h`);
  assert.equal(off.status, 200);
  assert.equal(off.body.data.enabled, false);
  assert.equal(off.body.data.latencyOffsetSeconds, 30);
  assert.deepEqual(off.body.data.series, []);
});

test('AC-01 延迟秒数与启动参数一致：VM_LATENCY_OFFSET=1m 返回 60', async (t) => {
  if (!vm) return t.skip('真实 VictoriaMetrics 不可用');
  const world = await startWorld({
    env: { ...RELAXED, VM_URL: vm.url, VM_LATENCY_OFFSET: '1m' },
  });
  t.after(() => world.dispose());
  const host = await world.request('/api/v1/hosts', { method: 'POST', body: { name: 'T2VM-LAG' } });
  const response = await world.request(`/api/v1/hosts/${host.body.data.id}/metrics?range=1h`);
  assert.equal(response.status, 200, response.text);
  assert.equal(response.body.data.enabled, true);
  assert.equal(response.body.data.latencyOffsetSeconds, 60);
});

test('AC-01 延迟参数两端空白：API 生效秒数与 shell trim 后一致', async (t) => {
  for (const [raw, expected] of [
    [' 1m ', 60],
    ['\t30s\t', 30],
    ['   ', 10],
  ] as Array<[string, number]>) {
    const world = await startWorld({
      env: { ...RELAXED, VM_ENABLED: '0', VM_URL: 'http://127.0.0.1:1', VM_LATENCY_OFFSET: raw },
    });
    t.after(() => world.dispose());
    const host = await world.request('/api/v1/hosts', {
      method: 'POST',
      body: { name: 'T2VM-TRIM' },
    });
    const response = await world.request(`/api/v1/hosts/${host.body.data.id}/metrics?range=1h`);
    assert.equal(response.status, 200);
    assert.equal(
      response.body.data.latencyOffsetSeconds,
      expected,
      `VM_LATENCY_OFFSET=${JSON.stringify(raw)}`,
    );
  }
});

test('AC-06 非 ASCII 空白不 trim：API 生效秒数与 shell 一致回退 10', async (t) => {
  const NBSP = '\u00a0';
  const IDEOGRAPHIC_SPACE = '\u3000';
  const BOM = '\ufeff';
  for (const [raw, expected] of [
    [`${NBSP}30s`, 10],
    [`30s${NBSP}`, 10],
    [`${IDEOGRAPHIC_SPACE}30s`, 10],
    [`${BOM}30s`, 10],
    [` ${NBSP}1m${NBSP} `, 10],
    ['\v30s\f', 30],
  ] as Array<[string, number]>) {
    const world = await startWorld({
      env: { ...RELAXED, VM_ENABLED: '0', VM_URL: 'http://127.0.0.1:1', VM_LATENCY_OFFSET: raw },
    });
    t.after(() => world.dispose());
    const host = await world.request('/api/v1/hosts', {
      method: 'POST',
      body: { name: 'T2VM-NONASCII' },
    });
    const response = await world.request(`/api/v1/hosts/${host.body.data.id}/metrics?range=1h`);
    assert.equal(response.status, 200);
    assert.equal(
      response.body.data.latencyOffsetSeconds,
      expected,
      `VM_LATENCY_OFFSET=${JSON.stringify(raw)}`,
    );
  }
});

test('AC-04 VM 不可达：固定 503，不回显地址/上游错误', async (t) => {
  const down = await startWorld({ env: { ...RELAXED, VM_URL: 'http://127.0.0.1:1' } });
  t.after(() => down.dispose());
  const host = await down.request('/api/v1/hosts', { method: 'POST', body: { name: 'T2VM-503' } });
  const unavailable = await down.request(`/api/v1/hosts/${host.body.data.id}/metrics?range=1h`);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.body.error.code, 'vm_unavailable');
  assert.equal(unavailable.body.error.message, '长期历史暂不可用');
  assert.deepEqual(unavailable.body.error.fieldErrors, []);
  assert.ok(!unavailable.text.includes('127.0.0.1'));
  assert.ok(!unavailable.text.includes('ECONNREFUSED'));
});

test('AC-04 10s 缓存：停 VM 后 TTL 内命中，TTL 后 503', async (t) => {
  if (!vm) return;
  const cached = await startWorld({ env: { ...RELAXED, VM_URL: vm.url } });
  t.after(() => cached.dispose());
  const host = await cached.request('/api/v1/hosts', {
    method: 'POST',
    body: { name: 'T2VM-CACHE' },
  });
  const id = host.body.data.id;
  const first = await cached.request(`/api/v1/hosts/${id}/metrics?range=1h`);
  assert.equal(first.status, 200);
  assert.equal(first.body.data.enabled, true);
  await stopVmOnce();
  const within = await cached.request(`/api/v1/hosts/${id}/metrics?range=1h`);
  assert.equal(within.status, 200, 'TTL 内命中缓存');
  await new Promise((resolve) => setTimeout(resolve, 10_200));
  const expired = await cached.request(`/api/v1/hosts/${id}/metrics?range=1h`);
  assert.equal(expired.status, 503, 'TTL 后重新查询 VM');
  assert.equal(expired.body.error.code, 'vm_unavailable');
});

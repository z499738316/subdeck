import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { generateSecretKey } from '../src/platform/crypto.js';
import { buildReportPayload, startHostsWorld } from './helpers/monitor-hosts-world.ts';
import { startRealVm } from './helpers/vm-real.ts';

/*
 * AC-04 长 range 真实 VM 回归：VM 以生产默认参数启动（不传 -search.disableCache，
 * latencyOffset=30s），验证查询 API 对 24h/7d/30d 不会再返回空序列。
 *
 * 缺陷背景：VM 默认用 rollup 结果缓存，命中缓存时求值时间戳按缓存网格对齐，
 * 刚写入的样本会落在最后一个求值点之后；7d/30d（step 1800/7200）稳定返回
 * series:[]，24h 偶发。修复为查询客户端逐次带 nocache=1。
 */
type StartWorldOptions = { env?: Record<string, string> };
type WorldRequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: string | Buffer;
  headers?: Record<string, string>;
  auth?: boolean;
};
type Series = { metric: string; points: Array<[number, number]> };
type HostData = {
  id?: number;
  token?: string;
  range?: string;
  step?: number;
  enabled?: boolean;
  series: Series[];
};
type WorldResponse = {
  status: number;
  headers: Record<string, string>;
  buffer: Buffer;
  text: string;
  body: { data: HostData };
};
type World = {
  request: (pathname: string, options?: WorldRequestOptions) => Promise<WorldResponse>;
  run: (sql: string, params?: Array<string | number>) => unknown;
  dispose: () => Promise<void>;
};

const vm = await startRealVm({ retention: '1d', latencyOffset: '30s' });
let world: World | null = null;
let vmStopped = false;

function requireWorld(): World {
  if (world === null) throw new Error('world 尚未初始化');
  return world;
}
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-vm-long-key-'));
const keyFile = path.join(keyDir, 'secret.key');
generateSecretKey(keyFile);
const startWorld = (options: StartWorldOptions = {}): Promise<World> =>
  startHostsWorld({
    ...options,
    env: { SECRET_KEY_PATH: keyFile, ...(options.env || {}) },
  });

test.after(async () => {
  await world?.dispose();
  if (vm && !vmStopped) {
    vmStopped = true;
    await vm.stop();
  }
  fs.rmSync(keyDir, { recursive: true, force: true });
});

test.before(async () => {
  if (!vm) return;
  // 同一 world/VM：两个场景的主机 ID 不同，避免不同 DATA_DIR 的 host_id=1 在 VM 中撞标签。
  world = await startWorld({ env: { VM_ENABLED: '1', VM_URL: vm.url } });
});

if (!vm) {
  test('长 range 查询真实 VM 回归', (t) =>
    t.skip('真实 VictoriaMetrics 不可用：设置 VM_TEST_BINARY 或本地镜像'));
}

const RANGES = [
  { range: '24h', step: 300, seconds: 86_400 },
  { range: '7d', step: 1800, seconds: 604_800 },
  { range: '30d', step: 7200, seconds: 2_592_000 },
];

async function createReportableHost(world: World, name: string) {
  const created = await world.request('/api/v1/hosts', {
    method: 'POST',
    body: { name, group: 'T2-LONG' },
  });
  assert.equal(created.status, 201, created.text);
  const id = created.body.data.id;
  if (id === undefined) throw new Error('创建主机响应缺少 id');
  const token = await world.request(`/api/v1/hosts/${id}/secrets/token/reveal`, {
    method: 'POST',
    body: {},
  });
  return { id, bearer: { authorization: `Bearer ${token.body.data.token}` } };
}

async function report(
  world: World,
  host: { id: number; bearer: { authorization: string } },
  payload: ReturnType<typeof buildReportPayload>,
) {
  const response = await world.request('/api/v1/host/report', {
    method: 'POST',
    body: payload,
    headers: host.bearer,
  });
  assert.equal(response.status, 200, response.text);
  // 绕过同一 token 15 秒上报间隔，连续样本按真实时间戳写入。
  world.run('UPDATE hosts SET last_seen_ms = 0 WHERE id = ?', [host.id]);
}

function cpuSeries(body: HostData) {
  const series = body.series.find((item: Series) => item.metric === 'subdeck_host_cpu_percent');
  assert.ok(series, `缺少 CPU 序列：${JSON.stringify(body.series.map((s) => s.metric))}`);
  return series;
}

function assertPoints(series: Series, expectedValues: number[], range: string) {
  assert.ok(series.points.length >= 1, `${range} 应至少 1 个点`);
  let previous = -Infinity;
  for (const [at, value] of series.points) {
    assert.ok(Number.isSafeInteger(at) && at > 0, '时间戳为 Unix 秒');
    assert.ok(at > previous, '点按时间升序');
    previous = at;
    assert.ok(Number.isFinite(value), '数值有限');
    assert.ok(expectedValues.includes(value), `${range} 数值应在 ${expectedValues} 中：${value}`);
  }
}

async function waitApiVisible(world: World, hostId: number) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const response = await world.request(`/api/v1/hosts/${hostId}/metrics?range=1h`);
    if (response.status === 200 && response.body.data.series.length > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('真实 VM 写入可见超时');
}

test('AC-04 单样本：24h/7d/30d 默认 step 均返回非空且数值正确', async (t) => {
  if (!vm) return t.skip('真实 VM 不可用');
  const host = await createReportableHost(requireWorld(), 'T2-LONG-SINGLE');
  const ts = Math.floor(Date.now() / 1000) - 120;
  await report(
    requireWorld(),
    host,
    buildReportPayload({
      ts,
      cpu_pct: 41.5,
      net_rx_total_bytes: 1000,
      net_tx_total_bytes: 2000,
    }),
  );
  await waitApiVisible(requireWorld(), host.id);

  for (const { range, step, seconds } of RANGES) {
    const response = await requireWorld().request(
      `/api/v1/hosts/${host.id}/metrics?range=${range}`,
    );
    assert.equal(response.status, 200, response.text);
    assert.equal(response.body.data.range, range);
    assert.equal(response.body.data.step, step);
    assert.equal(response.body.data.enabled, true);
    const cpu = cpuSeries(response.body.data);
    assertPoints(cpu, [41.5], range);
    const up = response.body.data.series.find((item: Series) => item.metric === 'subdeck_host_up');
    assert.ok(up && up.points.length >= 1, `${range} 应有 up 序列`);
    const now = Math.floor(Date.now() / 1000);
    for (const [at] of cpu.points) {
      assert.ok(at >= now - seconds - step && at <= now + 60, `${range} 点应在查询窗口内`);
    }
  }
});

test('AC-04 连续样本：24h/7d/30d 返回连续点且网络速率无异常', async (t) => {
  if (!vm) return t.skip('真实 VM 不可用');
  const host = await createReportableHost(requireWorld(), 'T2-LONG-SERIES');
  const now = Math.floor(Date.now() / 1000);
  const samples = [
    { ts: now - 240, cpu: 11 },
    { ts: now - 180, cpu: 22 },
    { ts: now - 120, cpu: 33 },
  ];
  for (const [index, sample] of samples.entries()) {
    await report(
      requireWorld(),
      host,
      buildReportPayload({
        ts: sample.ts,
        cpu_pct: sample.cpu,
        net_rx_total_bytes: 1000 + index * 5000,
        net_tx_total_bytes: 2000 + index * 5000,
      }),
    );
  }
  await waitApiVisible(requireWorld(), host.id);

  for (const { range } of RANGES) {
    const response = await requireWorld().request(
      `/api/v1/hosts/${host.id}/metrics?range=${range}`,
    );
    assert.equal(response.status, 200, response.text);
    const cpu = cpuSeries(response.body.data);
    assertPoints(cpu, [11, 22, 33], range);
    const receive = response.body.data.series.find(
      (item: Series) => item.metric === 'subdeck_host_network_receive_bytes_per_second',
    );
    if (receive) {
      for (const [, value] of receive.points) {
        assert.ok(Number.isFinite(value) && value >= 0, '速率非负有限');
      }
    }
  }

  // 更细的 step 下应看到多个时间点（连续样本），而不是只有单点。
  const fine = await requireWorld().request(`/api/v1/hosts/${host.id}/metrics?range=24h&step=120`);
  assert.equal(fine.status, 200, fine.text);
  assert.ok(cpuSeries(fine.body.data).points.length >= 2, '连续样本应返回多个点');
});

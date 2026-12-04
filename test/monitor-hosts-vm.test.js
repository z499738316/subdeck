import assert from 'node:assert/strict';
import test from 'node:test';
import { buildReportPayload, startHostsWorld } from './helpers/monitor-hosts-world.js';
import { startRealVm, vmQueryRange, vmSeries, waitForValue } from './helpers/vm-real.js';

/*
 * 主机指标真实 VM 集成（AC-01/04.4）：不 mock 成功。
 * 同一临时实例内：全字段上报 14 指标、缺可选字段无延迟/丢包、被拒请求不写、
 * 改名后按 host_id 合并为单序列。所有查询按本实例的唯一 host_id 过滤。
 */
const vm = await startRealVm();
if (!vm) {
  test('主机 VM 集成', (t) =>
    t.skip('真实 VictoriaMetrics 不可用：设置 VM_TEST_BINARY 或本地镜像'));
}

const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const state = { world: null, hostA: null, hostB: null, hostC: null, ts: 0, ts1: 0, ts2: 0 };

async function metricValue(hostId, metric, tsMs) {
  const ts = Math.floor(tsMs / 1000);
  const result = await vmQueryRange(vm.url, `${metric}{host_id="${hostId}"}`, {
    start: ts - 1,
    end: ts + 2,
    step: 1,
  });
  const series = result.find((item) => item.metric?.__name__ === metric);
  const point = series?.values?.find(([at]) => at === ts);
  return point ? Number(point[1]) : null;
}

function lastValue(result) {
  const points = result[0]?.values || [];
  return points.length ? Number(points[points.length - 1][1]) : null;
}

async function createHost(world, name) {
  const created = await world.request('/api/hosts', {
    method: 'POST',
    body: { name, group: 'T2组' },
  });
  assert.equal(created.status, 201, created.text);
  const id = created.body.host.id;
  const token = await world.request(`/api/hosts/${id}/token`, { method: 'POST', body: {} });
  return { id, bearer: { authorization: `Bearer ${token.body.token}` } };
}

function fullPayload(ts) {
  return buildReportPayload({
    ts,
    cpu_pct: 12.5,
    load1: 0.5,
    load5: 0.6,
    load15: 0.7,
    mem_total_bytes: 8_000_000_000,
    mem_used_bytes: 3_200_000_000,
    disk_total_bytes: 100_000_000_000,
    disk_used_bytes: 25_000_000_000,
    net_rx_total_bytes: 123_456,
    net_tx_total_bytes: 654_321,
    uptime_seconds: 4242,
    latency_ms: 17,
    packet_loss_pct: 0,
  });
}

async function report(world, host, body) {
  return world.request('/api/host/report', { method: 'POST', body, headers: host.bearer });
}

test.before(async () => {
  if (!vm) return;
  state.world = await startHostsWorld({
    env: { VM_ENABLED: '1', VM_URL: vm.url, VM_QUEUE_MAX: '500' },
  });
  const world = state.world;
  state.ts = Math.floor(Date.now() / 1000) - 120;
  state.hostA = await createHost(world, `T2VM-H-${suffix}-a\\b"c`);
  assert.equal((await report(world, state.hostA, fullPayload(state.ts))).status, 200);
  state.hostB = await createHost(world, `T2VM-H-${suffix}-b`);
  const old = buildReportPayload({
    ts: state.ts,
    latency_ms: undefined,
    packet_loss_pct: undefined,
  });
  assert.equal((await report(world, state.hostB, old)).status, 200);
  state.hostC = await createHost(world, `T2VM-H-${suffix}-rename`);
  state.ts1 = state.ts - 60;
  assert.equal(
    (await report(world, state.hostC, buildReportPayload({ ts: state.ts1, cpu_pct: 10 }))).status,
    200,
  );
  const rename = await world.request(`/api/hosts/${state.hostC.id}`, {
    method: 'PUT',
    body: { name: `T2VM-H-${suffix}-renamed` },
  });
  assert.equal(rename.status, 200);
  world.run('UPDATE hosts SET last_seen_ms = 0 WHERE id = ?', [state.hostC.id]);
  state.ts2 = state.ts1 + 60;
  assert.equal(
    (await report(world, state.hostC, buildReportPayload({ ts: state.ts2, cpu_pct: 20 }))).status,
    200,
  );
  await waitForValue(
    async () =>
      (await metricValue(state.hostA.id, 'subdeck_host_cpu_percent', state.ts * 1000)) !== null &&
      (await metricValue(state.hostB.id, 'subdeck_host_cpu_percent', state.ts * 1000)) !== null &&
      (await metricValue(state.hostC.id, 'subdeck_host_cpu_percent', state.ts2 * 1000)) !== null,
    { label: '主机指标可见' },
  );
});

test.after(async () => {
  await state.world?.dispose();
  await vm?.stop();
});

const EXPECTED = {
  subdeck_host_cpu_percent: 12.5,
  subdeck_host_load1: 0.5,
  subdeck_host_load5: 0.6,
  subdeck_host_load15: 0.7,
  subdeck_host_memory_used_bytes: 3_200_000_000,
  subdeck_host_memory_total_bytes: 8_000_000_000,
  subdeck_host_disk_used_bytes: 25_000_000_000,
  subdeck_host_disk_total_bytes: 100_000_000_000,
  subdeck_host_network_receive_bytes_total: 123_456,
  subdeck_host_network_transmit_bytes_total: 654_321,
  subdeck_host_uptime_seconds: 4242,
  subdeck_host_latency_ms: 17,
  subdeck_host_packet_loss_percent: 0,
  subdeck_host_up: 1,
};

test('AC-01 全字段：14 指标数值与上报一致', async () => {
  if (!vm) return;
  for (const [metric, value] of Object.entries(EXPECTED)) {
    assert.equal(
      await metricValue(state.hostA.id, metric, state.ts * 1000),
      value,
      `${metric} 与 payload 一致`,
    );
  }
});

test('AC-01 样本时间/标签转义/改名后标签变体', async () => {
  if (!vm) return;
  const stamp = await vmQueryRange(
    vm.url,
    `timestamp(subdeck_host_cpu_percent{host_id="${state.hostA.id}"})`,
    { start: state.ts, end: state.ts + 2, step: 1 },
  );
  assert.equal(lastValue(stamp), state.ts, '样本时间等于上报 ts');
  const labels = await vmSeries(vm.url, `subdeck_host_cpu_percent{host_id="${state.hostA.id}"}`);
  assert.equal(labels.length, 1);
  assert.deepEqual(Object.keys(labels[0]).sort(), ['__name__', 'group', 'host_id', 'host_name']);
  assert.equal(labels[0].host_name, `T2VM-H-${suffix}-a\\b"c`, '标签值可还原（反斜杠/引号）');
  assert.equal(labels[0].group, 'T2组');
  const variants = await vmSeries(vm.url, `subdeck_host_cpu_percent{host_id="${state.hostC.id}"}`);
  assert.equal(variants.length, 2, 'VM 中改名产生两个标签组合');
});

test('AC-01 旧采集器缺可选字段：无延迟/丢包点', async () => {
  if (!vm) return;
  assert.equal(await metricValue(state.hostB.id, 'subdeck_host_latency_ms', state.ts * 1000), null);
  assert.equal(
    await metricValue(state.hostB.id, 'subdeck_host_packet_loss_percent', state.ts * 1000),
    null,
  );
  assert.equal(await metricValue(state.hostB.id, 'subdeck_host_up', state.ts * 1000), 1);
});

test('AC-01 被拒请求不写：409 重放与 401 错误 token', async () => {
  if (!vm) return;
  const world = state.world;
  const replay = await report(world, state.hostA, fullPayload(state.ts));
  assert.equal(replay.status, 409);
  const badToken = await world.request('/api/host/report', {
    method: 'POST',
    body: buildReportPayload({ ts: state.ts + 1 }),
    headers: { authorization: 'Bearer hk_invalid' },
  });
  assert.equal(badToken.status, 401);
  const count = await vmQueryRange(
    vm.url,
    `count_over_time(subdeck_host_up{host_id="${state.hostA.id}"}[1h])`,
    { start: state.ts, end: state.ts + 120, step: 60 },
  );
  assert.equal(lastValue(count), 1, '被拒请求不得产生新点');
});

test('AC-04.4 查询 API 按 host_id 合并为单序列，时间不重复', async () => {
  if (!vm) return;
  const api = await state.world.request(`/api/hosts/${state.hostC.id}/metrics?range=1h`);
  assert.equal(api.status, 200, api.text);
  const cpu = api.body.series.find((item) => item.metric === 'subdeck_host_cpu_percent');
  assert.ok(cpu, '查询 API 必须返回 CPU 序列');
  const stamps = cpu.points.map(([at]) => at);
  assert.deepEqual(
    stamps,
    [...stamps].sort((a, b) => a - b),
    '时间升序',
  );
  assert.equal(new Set(stamps).size, stamps.length, '同一时间不得重复');
  assert.ok(stamps.length >= 2, '改名前后都有点');
  assert.ok(
    api.body.series.every((item) => !('labels' in item)),
    '响应不返回标签',
  );
});

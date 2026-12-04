import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  cleanupWorld,
  configureVmForTest,
  createHandlerWorld,
  createScopedStore,
  disableVmForTest,
  getPrivateIpv4,
  resetSchedulerForTest,
  runDueMonitors,
  startHttpServer,
  store,
  uniqueName,
} from './helpers/monitor-services-world.js';
import { startRealVm, vmQueryRange, vmSeries, waitForValue } from './helpers/vm-real.js';
import { queryMonitorMetrics } from '../src/modules/vm-metrics/queries.js';

/*
 * 服务指标真实 VM 集成（AC-02）：本地私有 IPv4 目标 + 真实探测 + 真实 VM。
 * 成功/HTTP 500/恢复、HTTP 状态与证书、标签白名单、目标 URL 不入标签。
 */
const vm = await startRealVm({ latencyOffset: '0s' });
if (!vm) {
  test('服务 VM 集成', (t) =>
    t.skip('真实 VictoriaMetrics 不可用：设置 VM_TEST_BINARY 或本地镜像'));
}

const privateIp = getPrivateIpv4();
const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const state = {
  world: null,
  http: null,
  tls: null,
  baseNow: 0,
  beats: [],
  ts: [],
  certValue: null,
};

function scopedDeps(overrides = {}) {
  return {
    store: createScopedStore(),
    notify: async () => ({ result: 'none', detail: '' }),
    ...overrides,
  };
}

function secondOf(iso) {
  return Math.ceil(Date.parse(iso) / 1000);
}

async function pointAt(metric, monitorId, ts) {
  const result = await vmQueryRange(vm.url, `${metric}{monitor_id="${monitorId}"}`, {
    start: ts,
    end: ts + 2,
    step: 1,
  });
  const point = result[0]?.values?.find(([at]) => at >= ts);
  return point ? Number(point[1]) : null;
}

async function runTick(now, deps) {
  const run = await runDueMonitors({ now, deps });
  await Promise.all(run.tasks);
  return run;
}

async function createMonitor(world, label, target) {
  const created = await world.call('handleCreateMonitor', {
    body: {
      name: uniqueName(label),
      group: 'T2组',
      type: 'http',
      target,
      expectedStatus: 200,
      intervalSeconds: 60,
      retries: 0,
      notifyEnabled: false,
    },
  });
  assert.equal(created.status, 201, created.json()?.error?.message);
  return created.json().monitor.id;
}

async function setupHttp() {
  let mode = 200;
  const marker = `/T2VM-${suffix}-target`;
  const server = await startHttpServer((req, res) => {
    res.writeHead(mode, { 'content-type': 'text/plain' });
    res.end('ok');
  }, privateIp);
  const id = await createMonitor(state.world, 'vm-http', `${server.url}${marker}`);
  return {
    server,
    id,
    marker,
    setMode: (next) => {
      mode = next;
    },
  };
}

function generateCert(dir) {
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  const result = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '30',
      '-subj',
      `/CN=${privateIp}`,
      '-addext',
      `subjectAltName=IP:${privateIp}`,
      '-addext',
      'basicConstraints=critical,CA:TRUE',
    ],
    { encoding: 'utf8', timeout: 30_000 },
  );
  return result.status === 0 ? { keyPath, certPath } : null;
}

async function setupTls() {
  if (spawnSync('openssl', ['version']).status !== 0) return null;
  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-vm-tls-'));
  const cert = generateCert(certDir);
  if (!cert) return { certDir, server: null };
  const server = https.createServer(
    { key: fs.readFileSync(cert.keyPath), cert: fs.readFileSync(cert.certPath) },
    (req, res) => {
      res.writeHead(200);
      res.end('ok');
    },
  );
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, privateIp, resolve);
  });
  const id = await createMonitor(
    state.world,
    'vm-tls',
    `https://${privateIp}:${server.address().port}/`,
  );
  return { server, id, certDir, ca: fs.readFileSync(cert.certPath) };
}

async function waitAllPoints() {
  const [ts1, ts2, ts3] = state.ts;
  const tlsTs = state.ts[3];
  await waitForValue(
    async () =>
      (await pointAt('subdeck_service_up', state.http.id, ts1)) === 1 &&
      (await pointAt('subdeck_service_up', state.http.id, ts2)) === 0 &&
      (await pointAt('subdeck_service_up', state.http.id, ts3)) === 1 &&
      (!state.tls?.id ||
        (await pointAt('subdeck_service_cert_expires_timestamp_seconds', state.tls.id, tlsTs)) !==
          null),
    { label: '服务指标可见' },
  );
}

test.before(async () => {
  if (!vm || !privateIp) return;
  configureVmForTest({ url: vm.url, queueMax: 500 });
  resetSchedulerForTest();
  cleanupWorld();
  state.world = createHandlerWorld();
  state.http = await setupHttp();
  state.tls = await setupTls();
  state.baseNow = Date.now() - 180_000;
  const deps = () => scopedDeps();
  await runTick(state.baseNow, deps());
  state.beats.push(store.listRecentHeartbeats(state.http.id).at(-1));
  state.http.setMode(500);
  await runTick(state.baseNow + 60_000, deps());
  state.beats.push(store.listRecentHeartbeats(state.http.id).at(-1));
  state.http.setMode(200);
  const tlsDeps = state.tls?.ca ? scopedDeps({ ca: state.tls.ca }) : deps();
  await runTick(state.baseNow + 120_000, tlsDeps);
  state.beats.push(store.listRecentHeartbeats(state.http.id).at(-1));
  const tlsBeat = state.tls?.id ? store.listRecentHeartbeats(state.tls.id).at(-1) : null;
  state.beats.push(tlsBeat);
  state.ts = state.beats.map((beat) => (beat ? secondOf(beat.checkedAt) : 0));
  await waitAllPoints();
});

test.after(async () => {
  await state.http?.server.close();
  if (state.tls?.server) await new Promise((resolve) => state.tls.server.close(resolve));
  if (state.tls?.certDir) fs.rmSync(state.tls.certDir, { recursive: true, force: true });
  resetSchedulerForTest();
  cleanupWorld();
  disableVmForTest();
  await vm?.stop();
});

test('AC-02 成功/HTTP 500/恢复：up、状态码与延迟', async () => {
  if (!vm || !privateIp) return;
  const [ts1, ts2, ts3] = state.ts;
  assert.deepEqual(
    state.beats.slice(0, 3).map((beat) => beat.status),
    ['up', 'down', 'up'],
  );
  assert.equal(await pointAt('subdeck_service_up', state.http.id, ts1), 1);
  assert.ok((await pointAt('subdeck_service_latency_ms', state.http.id, ts1)) >= 0);
  assert.equal(await pointAt('subdeck_service_http_status', state.http.id, ts1), 200);
  assert.equal(await pointAt('subdeck_service_up', state.http.id, ts2), 0);
  assert.equal(await pointAt('subdeck_service_http_status', state.http.id, ts2), 500);
  assert.equal(await pointAt('subdeck_service_latency_ms', state.http.id, ts2), null);
  assert.equal(await pointAt('subdeck_service_up', state.http.id, ts3), 1);
});

test('AC-02 样本时间等于 checked_at；标签白名单且不含目标 URL', async () => {
  if (!vm || !privateIp) return;
  const ts1 = state.ts[0];
  const stamp = await vmQueryRange(
    vm.url,
    `timestamp(subdeck_service_up{monitor_id="${state.http.id}"})`,
    { start: ts1, end: ts1 + 2, step: 1 },
  );
  const lastStamp = stamp[0]?.values?.at(-1)?.[1];
  assert.equal(
    Math.floor(Number(lastStamp)),
    Math.floor(Date.parse(state.beats[0].checkedAt) / 1000),
    '样本时间等于 checked_at',
  );
  const labels = await waitForValue(
    async () => {
      const rows = await vmSeries(vm.url, `subdeck_service_up{monitor_id="${state.http.id}"}`, {
        start: ts1 - 60,
        end: Math.floor(Date.now() / 1000),
      });
      return rows.length ? rows : null;
    },
    { label: '服务标签' },
  );
  assert.equal(labels.length, 1, '改名无变体时只有一组标签');
  assert.deepEqual(Object.keys(labels[0]).sort(), ['__name__', 'group', 'monitor_id', 'name']);
  const monitorRow = store.getMonitorRow(state.http.id);
  assert.equal(labels[0].name, monitorRow.name);
  assert.equal(labels[0].group, 'T2组');
  assert.ok(!JSON.stringify(labels).includes(state.http.marker), '目标路径不得进入标签');
  assert.ok(!JSON.stringify(labels).includes('http://'), '目标 URL 不得进入标签');
});

test('AC-02 HTTPS 证书到期 Unix 秒写入 VM', async (t) => {
  if (!vm || !privateIp) return;
  if (!state.tls?.id) {
    t.skip('openssl 不可用或证书生成失败（环境阻塞）');
    return;
  }
  const ts4 = state.ts[3];
  assert.equal(state.beats[3].status, 'up');
  const certValue = await pointAt(
    'subdeck_service_cert_expires_timestamp_seconds',
    state.tls.id,
    ts4,
  );
  const expected = Date.parse(store.getMonitorRow(state.tls.id).cert_expires_at) / 1000;
  assert.ok(Math.abs(certValue - expected) <= 2, '证书到期 Unix 秒与心跳一致');
  assert.equal(await pointAt('subdeck_service_http_status', state.tls.id, ts4), 200);
});

test('AC-04/06 服务长 range：24h/7d/30d 返回可用率/延迟/状态码', async (t) => {
  if (!vm || !privateIp) return t.skip('真实 VM 或私有 IPv4 不可用');
  const config = {
    baseUrl: vm.url,
    queryTimeoutMs: 3000,
    responseLimitBytes: 4 * 1024 * 1024,
  };
  for (const [range, effectiveStep, rangeSeconds] of [
    ['24h', 300, 86_400],
    ['7d', 1800, 604_800],
    ['30d', 7200, 2_592_000],
  ]) {
    const series = await queryMonitorMetrics({
      id: state.http.id,
      type: 'http',
      args: { range, effectiveStep, rangeSeconds },
      config,
    });
    const availability = series.find(
      (item) => item.metric === 'subdeck_service_availability_percent',
    );
    assert.ok(availability?.points.length >= 1, `${range} 应有可用率序列（VM 缓存回归）`);
    for (const [, value] of availability.points) {
      assert.ok(value >= 0 && value <= 100, `${range} 可用率在 0–100`);
    }
    assert.ok(
      series.some((item) => item.metric === 'subdeck_service_latency_ms'),
      `${range} 应有延迟序列`,
    );
    assert.ok(
      series.some((item) => item.metric === 'subdeck_service_http_status'),
      `${range} 应有 HTTP 状态序列`,
    );
  }
});

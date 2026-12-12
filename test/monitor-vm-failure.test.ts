import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateSecretKey } from '../src/platform/crypto.js';
import { buildReportPayload, startHostsWorld } from './helpers/monitor-hosts-world.js';

type StartWorldOptions = { env?: Record<string, string> };
type WorldRequestOptions = {
  method?: string;
  body?: unknown;
  rawBody?: unknown;
  headers?: Record<string, string>;
  auth?: boolean;
};
type WorldBody = { data: { id: number; token: string } };
type WorldResponse = {
  status: number;
  headers: Record<string, string>;
  buffer: Buffer;
  text: string;
  body: WorldBody;
};
type World = {
  request: (pathname: string, options?: WorldRequestOptions) => Promise<WorldResponse>;
  get: (sql: string, params?: Array<string | number>) => { n: number };
  run: (sql: string, params?: Array<string | number>) => unknown;
  getLog: () => string;
  dispose: () => Promise<void>;
};

// 3.0 空库不自动生成 secret.key（B4 口径）：主机创建/凭据加解密需要显式 key。
const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'subdeck-vm-failure-key-'));
const keyFile = path.join(keyDir, 'secret.key');
generateSecretKey(keyFile);
function startWorld(options: StartWorldOptions = {}): Promise<World> {
  return startHostsWorld({
    ...options,
    env: { SECRET_KEY_PATH: keyFile, ...(options.env || {}) },
  });
}
test.after(() => fs.rmSync(keyDir, { recursive: true, force: true }));

/*
 * 写入失败隔离（AC-03）：VM 假 500 / 黑洞 / 队列满时上报仍 200、SQLite 仍写、
 * 日志有计数/类别且不含 token/目标/响应正文；恢复后新点继续写，不补发。
 */
const suffix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

function closeServer(server: http.Server) {
  server.closeAllConnections?.();
  return new Promise<void>((resolve) => server.close(resolve as () => void));
}

function listen(server: http.Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    );
  });
}

async function createHost(world: World, label: string) {
  const created = await world.request('/api/v1/hosts', {
    method: 'POST',
    body: { name: `T2VM-F-${suffix}-${label}` },
  });
  assert.equal(created.status, 201, created.text);
  const token = await world.request(`/api/v1/hosts/${created.body.data.id}/secrets/token/reveal`, {
    method: 'POST',
    body: {},
  });
  return {
    id: created.body.data.id,
    bearer: { authorization: `Bearer ${token.body.data.token}` },
    token: token.body.data.token,
  };
}

function sampleCount(world: World, hostId: number) {
  return Number(world.get('SELECT COUNT(*) AS n FROM host_samples WHERE host_id = ?', [hostId]).n);
}

async function waitLog(world: World, needle: string, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (world.getLog().includes(needle)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`日志未出现 ${needle}：\n${world.getLog()}`);
}

test('AC-03 假 500：上报仍 200、SQLite 仍写、日志不含敏感值；恢复后继续写', async (t: TestContext) => {
  const bodies: string[] = [];
  let mode = 500;
  const canary = `canary-${suffix}`;
  const fakeVm = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      if (mode === 500) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(`${canary} http://${canary}.invalid/token`);
      } else {
        res.writeHead(204);
        res.end();
      }
    });
  });
  const vmUrl = await listen(fakeVm);
  t.after(() => closeServer(fakeVm));
  const world = await startWorld({ env: { VM_ENABLED: '1', VM_URL: vmUrl } });
  t.after(() => world.dispose());
  const host = await createHost(world, 'fake500');

  const startedAt = Date.now();
  const report = await world.request('/api/v1/host/report', {
    method: 'POST',
    body: buildReportPayload({ ts: Math.floor(Date.now() / 1000) - 120 }),
    headers: host.bearer,
  });
  assert.equal(report.status, 200, report.text);
  assert.ok(Date.now() - startedAt < 2000, '上报不得等待 VM');
  assert.equal(sampleCount(world, host.id), 1, 'SQLite 采样仍写入');
  await waitLog(world, 'VM 指标写入失败');
  const logs = world.getLog();
  assert.match(logs, /"category":"status"/);
  assert.ok(!logs.includes(canary), '日志不得含上游响应正文');
  assert.ok(!logs.includes(host.token), '日志不得含 token');
  assert.ok(!logs.includes('hk_'), '日志不得含 token 前缀');
  assert.ok(!logs.includes(vmUrl), '日志不得含 VM 地址');

  // 恢复：退避后新上报继续入队并成功（不要求补发失败批次）。
  mode = 204;
  await new Promise((resolve) => setTimeout(resolve, 5200));
  world.run('UPDATE hosts SET last_seen_ms = 0 WHERE id = ?', [host.id]);
  const report2 = await world.request('/api/v1/host/report', {
    method: 'POST',
    body: buildReportPayload({ ts: Math.floor(Date.now() / 1000) - 60 }),
    headers: host.bearer,
  });
  assert.equal(report2.status, 200, report2.text);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && bodies.length < 2) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(bodies.length >= 2, '恢复后发送新批次');
  assert.match(bodies.at(-1), /subdeck_host_cpu_percent/);
});

test('AC-03 黑洞上游：上报 1 秒内 200，SQLite 正常，2s 超时后记失败', async (t: TestContext) => {
  const blackhole = http.createServer(() => {
    /* 接受连接但永不响应 */
  });
  const vmUrl = await listen(blackhole);
  t.after(() => closeServer(blackhole));
  const world = await startWorld({ env: { VM_ENABLED: '1', VM_URL: vmUrl } });
  t.after(() => world.dispose());
  const host = await createHost(world, 'blackhole');
  const startedAt = Date.now();
  const report = await world.request('/api/v1/host/report', {
    method: 'POST',
    body: buildReportPayload({ ts: Math.floor(Date.now() / 1000) - 120 }),
    headers: host.bearer,
  });
  assert.equal(report.status, 200, report.text);
  assert.ok(Date.now() - startedAt < 1000, '入队不得阻塞上报');
  assert.equal(sampleCount(world, host.id), 1);
  await waitLog(world, 'VM 指标写入失败');
  assert.match(world.getLog(), /"category":"timeout"/);
  const health = await world.request('/health', { auth: false });
  assert.equal(health.status, 200, '进程存活');
});

test('AC-03 队列满：丢弃批次并计数，所有上报仍 200', async (t: TestContext) => {
  const blackhole = http.createServer(() => {});
  const vmUrl = await listen(blackhole);
  t.after(() => closeServer(blackhole));
  const world = await startWorld({
    env: { VM_ENABLED: '1', VM_URL: vmUrl, VM_QUEUE_MAX: '1' },
  });
  t.after(() => world.dispose());
  for (let index = 0; index < 3; index += 1) {
    const host = await createHost(world, `queue-${index}`);
    const report = await world.request('/api/v1/host/report', {
      method: 'POST',
      body: buildReportPayload({ ts: Math.floor(Date.now() / 1000) - 120 }),
      headers: host.bearer,
    });
    assert.equal(report.status, 200, report.text);
    assert.equal(sampleCount(world, host.id), 1);
  }
  await waitLog(world, 'VM 指标队列已满');
  const logs = world.getLog();
  assert.match(logs, /"droppedLines":\d+/);
  assert.ok(!logs.includes('hk_'));
});

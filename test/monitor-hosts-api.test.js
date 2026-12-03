/*
 * 主机管理 API / 公开产物下载回归：
 * - 未登录与 hk_ Bearer 都不能访问管理 API；
 * - 列表状态（pending/online/offline）、汇总只统计在线主机、离线保留最后快照；
 * - 速率间隔边界与曲线（缺失桶 null、最多 60 点）；
 * - 安装命令：base 严格校验、不读伪造转发头、token 只在 stdin、无 curl|sh；
 * - 产物下载 GET/HEAD、内容类型与缓存头、根与 /deck 前缀、404 纯文本 no-store；
 * - 审计不含完整 token；删除主机级联删除采样。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  HOST_NAME_PREFIX,
  buildReportPayload,
  startHostsWorld,
} from './helpers/monitor-hosts-world.js';

const assetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'R2-T-H-assets-'));
const assetVersionDir = path.join(assetDir, '1.2.3');
fs.mkdirSync(assetVersionDir, { recursive: true });
fs.writeFileSync(path.join(assetVersionDir, 'install.sh'), '#!/bin/sh\necho install\n');
fs.writeFileSync(path.join(assetVersionDir, 'SHA256SUMS'), '0'.repeat(64) + '  install.sh\n');
fs.writeFileSync(
  path.join(assetVersionDir, 'linux-amd64'),
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 1, 2, 3]),
);
fs.writeFileSync(
  path.join(assetVersionDir, 'linux-arm64'),
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 9, 8]),
);

const world = await startHostsWorld({ env: { HOST_AGENT_ASSET_DIR: assetDir } });
test.after(async () => {
  await world.dispose();
  fs.rmSync(assetDir, { recursive: true, force: true });
});

async function createHost(suffix) {
  const response = await world.request('/api/hosts', {
    method: 'POST',
    body: { name: `${HOST_NAME_PREFIX}${suffix}`, group: 'lab' },
  });
  assert.equal(response.status, 201, response.text);
  return response.body.host;
}

async function revealToken(id) {
  const response = await world.request(`/api/hosts/${id}/token`, { method: 'POST' });
  assert.equal(response.status, 200);
  return response.body.token;
}

function report(token, body) {
  return world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}` },
    body,
  });
}

const BAD_INSTALL_BASES = [
  'ftp://panel.example.com',
  'https://user:pass@panel.example.com',
  'https://panel.example.com/?x=1',
  'https://panel.example.com/#frag',
  "https://panel.example.com'/x",
  'https://panel.example.com/a b',
  'https://panel.example.com/a/../b',
  'https://',
  '',
  42,
];

/** 安装命令形态：先下载+校验后执行、token 只经 stdin、HTTPS proto 限制、无 curl|sh。 */
function assertInstallCommandShape(commands, token, base) {
  assert.match(commands.version, /^\d+\.\d+\.\d+$/);
  assert.ok(commands.root.includes(base));
  assert.ok(commands.root.includes(token));
  for (const pattern of [
    /mktemp -d/,
    /umask 077/,
    /trap /,
    /sha256sum/,
    /openssl/,
    /--proto '=https'/,
    /--proto-redir '=https'/,
    /--max-redirs 0/,
    /\[ -s install\.sh \]/,
    /\[ -s SHA256SUMS \]/,
    /printf '%s' '[^']+' \| SUBDECK_AGENT_BASE_URL=/,
    / sh "\$d\/install\.sh"/,
  ]) {
    assert.match(commands.root, pattern);
  }
  assert.match(commands.sudo, /sudo env SUBDECK_AGENT_BASE_URL=/);
  assert.match(commands.sudo, / sh -c /);
  assert.doesNotMatch(commands.root, /-k\b|--insecure|no-check-certificate/);
  assert.doesNotMatch(commands.root, /curl[^;|]*\|\s*sh/);
  assert.equal(commands.uninstall.includes(token), false);
  assert.match(commands.uninstall, /--uninstall/);
}

test('管理 API 未登录与 hk_ Bearer 一律 401', async () => {
  const host = await createHost('api-auth');
  const token = await revealToken(host.id);
  const endpoints = [
    ['GET', '/api/hosts'],
    ['POST', '/api/hosts'],
    ['PUT', `/api/hosts/${host.id}`],
    ['DELETE', `/api/hosts/${host.id}`],
    ['POST', `/api/hosts/${host.id}/rotate`],
    ['POST', `/api/hosts/${host.id}/token`],
    ['POST', `/api/hosts/${host.id}/install-command`],
  ];
  for (const [method, pathname] of endpoints) {
    const body = method === 'GET' ? undefined : {};
    const anonymous = await world.request(pathname, { method, auth: false, body });
    assert.equal(anonymous.status, 401, `${method} ${pathname}`);
    const withHostToken = await world.request(pathname, {
      method,
      auth: false,
      headers: { authorization: `Bearer ${token}` },
      body,
    });
    assert.equal(withHostToken.status, 401, `${method} ${pathname} + hk_`);
  }
});

test('GET /api/hosts 顶层 agentLatestVersion 等于当前发布版本', async () => {
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const list = await world.request('/api/hosts');
  assert.equal(list.status, 200);
  assert.match(list.body.agentLatestVersion, /^\d+\.\d+\.\d+$/);
  assert.equal(list.body.agentLatestVersion, pkg.version);
  assert.ok(Array.isArray(list.body.hosts));
  assert.equal(typeof list.body.summary, 'object');
});

test('状态判定与汇总只统计在线主机', async () => {
  const online = await createHost('status-online');
  const offline = await createHost('status-offline');
  const pending = await createHost('status-pending');
  const onlineToken = await revealToken(online.id);
  const offlineToken = await revealToken(offline.id);
  const ts = Math.floor(Date.now() / 1000);
  assert.equal((await report(onlineToken, buildReportPayload({ ts }))).status, 200);
  assert.equal((await report(offlineToken, buildReportPayload({ ts }))).status, 200);
  world.run('UPDATE hosts SET last_seen_ms = ? WHERE id = ?', [Date.now() - 121_000, offline.id]);

  const list = await world.request('/api/hosts');
  const byId = new Map(list.body.hosts.map((item) => [item.id, item]));
  assert.equal(byId.get(online.id).status, 'online');
  assert.equal(byId.get(offline.id).status, 'offline');
  assert.equal(byId.get(pending.id).status, 'pending');
  assert.notEqual(byId.get(offline.id).last, null);
  assert.equal(byId.get(offline.id).last.cpuPct, 10);
  assert.equal(byId.get(pending.id).last, null);
  assert.equal(
    byId.get(pending.id).tokenHint,
    `hk_••••${(await revealToken(pending.id)).slice(-4)}`,
  );

  const summary = list.body.summary;
  const onlineHosts = list.body.hosts.filter((entry) => entry.status === 'online');
  assert.equal(summary.total, list.body.hosts.length);
  assert.equal(summary.online + summary.offline + summary.pending, summary.total);
  assert.equal(summary.online, onlineHosts.length);
  assert.equal(summary.avgCpu, 10);
  assert.equal(summary.avgMemory, 40);
  assert.equal(summary.netUp, null);
  assert.equal(summary.netDown, null);
});

test('速率间隔 15–300 秒、计数器回退与 60 桶曲线', async () => {
  const host = await createHost('rates');
  const nowBucket = Math.floor(Date.now() / 60_000);
  const base = (nowBucket - 2) * 60_000 + 5_000;
  const insert = (receivedMs, rx, tx) =>
    world.run(
      `INSERT INTO host_samples
         (host_id, sampled_at, received_ms, ts, cpu_pct, mem_total_bytes, mem_used_bytes,
          disk_total_bytes, disk_used_bytes, net_rx_total_bytes, net_tx_total_bytes,
          load1, load5, load15, uptime_seconds, ip)
       VALUES (?, ?, ?, ?, 5, 100, 50, 100, 50, ?, ?, 0, 0, 0, 100, '')`,
      [
        host.id,
        new Date(receivedMs).toISOString(),
        receivedMs,
        Math.floor(receivedMs / 1000),
        rx,
        tx,
      ],
    );
  insert(base, 0, 0);
  insert(base + 60_000, 6_000, 3_000);
  insert(base + 120_000, 12_000, 6_000);

  let list = await world.request('/api/hosts');
  let item = list.body.hosts.find((entry) => entry.id === host.id);
  assert.equal(item.rateDown, 100);
  assert.equal(item.rateUp, 50);
  const nonNullDown = item.series.down.filter((value) => value !== null);
  assert.deepEqual(nonNullDown, [100, 100]);
  assert.equal(item.series.down.length, 60);
  assert.equal(item.series.down[0], null);

  // 间隔 10 秒 < 15 秒：该次不计算速率（显示 null）。
  const latest = base + 120_000;
  insert(latest + 10_000, 99_000, 99_000);
  list = await world.request('/api/hosts');
  item = list.body.hosts.find((entry) => entry.id === host.id);
  assert.equal(item.rateDown, null);
  assert.equal(item.rateUp, null);

  // 计数器回退：下行字节变小 → down null，上行仍可计算。
  insert(latest + 70_000, 1_000, 129_000);
  list = await world.request('/api/hosts');
  item = list.body.hosts.find((entry) => entry.id === host.id);
  assert.equal(item.rateDown, null);
  assert.equal(item.rateUp, 500);
});

test('删除主机要求名称精确匹配并级联删除采样', async () => {
  const host = await createHost('delete');
  const token = await revealToken(host.id);
  const ts = Math.floor(Date.now() / 1000);
  assert.equal((await report(token, buildReportPayload({ ts }))).status, 200);
  assert.equal(
    world.get('SELECT COUNT(*) AS count FROM host_samples WHERE host_id = ?', [host.id]).count,
    1,
  );

  const mismatch = await world.request(`/api/hosts/${host.id}`, {
    method: 'DELETE',
    body: { confirmName: 'wrong-name' },
  });
  assert.equal(mismatch.status, 400);
  assert.equal(world.get('SELECT id FROM hosts WHERE id = ?', [host.id]).id, host.id);

  const deleted = await world.request(`/api/hosts/${host.id}`, {
    method: 'DELETE',
    body: { confirmName: host.name },
  });
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.ok, true);
  assert.equal(
    world.get('SELECT COUNT(*) AS count FROM host_samples WHERE host_id = ?', [host.id]).count,
    0,
  );
  const rejected = await report(token, buildReportPayload({ ts: ts + 1 }));
  assert.equal(rejected.status, 401);
});

test('安装命令：base 校验、token 只经 stdin、伪造转发头无影响', async () => {
  const host = await createHost('install');
  const token = await revealToken(host.id);
  const base = 'https://panel.example.com/deck';
  const created = await world.request(`/api/hosts/${host.id}/install-command`, {
    method: 'POST',
    body: { base },
  });
  assert.equal(created.status, 200, created.text);
  assertInstallCommandShape(created.body, token, base);

  const forged = await world.request(`/api/hosts/${host.id}/install-command`, {
    method: 'POST',
    headers: { 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'http' },
    body: { base },
  });
  assert.equal(forged.status, 200);
  assert.deepEqual(forged.body, created.body);

  for (const bad of BAD_INSTALL_BASES) {
    const response = await world.request(`/api/hosts/${host.id}/install-command`, {
      method: 'POST',
      body: { base: bad },
    });
    assert.equal(response.status, 400, JSON.stringify(bad));
  }

  const audits = world.query(
    "SELECT action, detail, target_name FROM audit_logs WHERE action LIKE 'host.%'",
  );
  assert.ok(audits.some((row) => row.action === 'host.install_command'));
  for (const row of audits) {
    assert.doesNotMatch(String(row.detail), new RegExp(token));
    assert.doesNotMatch(String(row.target_name), new RegExp(token));
  }
});

test('产物下载 GET/HEAD、缓存头、根与 /deck 前缀、404', async () => {
  const script = await world.request('/api/host/agent/1.2.3/install.sh', { auth: false });
  assert.equal(script.status, 200);
  assert.equal(script.headers['content-type'], 'text/x-shellscript');
  assert.match(script.headers['cache-control'], /immutable/);
  assert.equal(script.text, '#!/bin/sh\necho install\n');

  const sums = await world.request('/api/host/agent/1.2.3/SHA256SUMS', { auth: false });
  assert.equal(sums.status, 200);
  assert.equal(sums.headers['content-type'], 'text/plain');
  assert.equal(sums.headers['cache-control'], 'no-store');

  const binary = await world.request('/api/host/agent/1.2.3/linux-amd64', { auth: false });
  assert.equal(binary.status, 200);
  assert.equal(binary.headers['content-type'], 'application/octet-stream');
  assert.match(binary.headers['cache-control'], /immutable/);
  assert.deepEqual([...binary.buffer], [0x7f, 0x45, 0x4c, 0x46, 0, 1, 2, 3]);

  const head = await world.request('/api/host/agent/1.2.3/linux-arm64', {
    method: 'HEAD',
    auth: false,
  });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers['content-length']), 6);
  assert.equal(head.buffer.length, 0);

  const deck = await world.request('/deck/api/host/agent/1.2.3/linux-amd64', { auth: false });
  assert.equal(deck.status, 200);
  assert.deepEqual(deck.buffer, binary.buffer);

  const missing = await world.request('/api/host/agent/9.9.9/install.sh', { auth: false });
  assert.equal(missing.status, 404);
  assert.match(missing.headers['content-type'], /^text\/plain/);
  assert.equal(missing.headers['cache-control'], 'no-store');

  const missingHead = await world.request('/api/host/agent/9.9.9/install.sh', {
    method: 'HEAD',
    auth: false,
  });
  assert.equal(missingHead.status, 404);
  assert.equal(missingHead.buffer.length, 0);
});

test('产物只经 /api/host/agent 流式下载，静态 /agent 路径（根与 /deck）404', async () => {
  for (const pathname of [
    '/agent/1.2.3/linux-amd64',
    '/agent/1.2.3/install.sh',
    '/deck/agent/1.2.3/linux-amd64',
    '/%2Fagent/1.2.3/linux-amd64',
    '/deck/%2Fagent/1.2.3/linux-amd64',
  ]) {
    const response = await world.request(pathname, { auth: false });
    assert.equal(response.status, 404, pathname);
  }
  const streamed = await world.request('/api/host/agent/1.2.3/linux-amd64', { auth: false });
  assert.equal(streamed.status, 200);
  assert.deepEqual([...streamed.buffer], [0x7f, 0x45, 0x4c, 0x46, 0, 1, 2, 3]);
});

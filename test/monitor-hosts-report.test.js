/*
 * 主机公开上报端点（POST /api/host/report）回归：
 * - 主路径落库、最后状态摘要（含 cpu_cores/virt/latency/packet_loss）、速率与 60 分钟曲线；
 * - 旧采集器载荷兼容（新字段缺失为 null）；
 * - 401 矩阵统一、白名单/边界/未知字段/used>total/__proto__ 400；
 * - 413/415/405、409 先于 429、per-token 15 秒 429 + Retry-After；
 * - 数据库文件不含完整 token 明文。
 * 使用 R2-T-H- 前缀名称与临时 DATA_DIR；不依赖真实外网。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HOST_NAME_PREFIX,
  buildReportPayload,
  startHostsWorld,
} from './helpers/monitor-hosts-world.js';

const world = await startHostsWorld();
test.after(async () => {
  await world.dispose();
});

async function createHost(suffix, extra = {}) {
  const response = await world.request('/api/hosts', {
    method: 'POST',
    body: { name: `${HOST_NAME_PREFIX}${suffix}`, ...extra },
  });
  assert.equal(response.status, 201, response.text);
  return response.body.host;
}

async function revealToken(id) {
  const response = await world.request(`/api/hosts/${id}/token`, { method: 'POST' });
  assert.equal(response.status, 200);
  return response.body.token;
}

function reportRequest(token, body, headers = {}) {
  return world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}`, ...headers },
    body,
  });
}

function sampleRowCount(hostId) {
  const row = world.get('SELECT COUNT(*) AS count FROM host_samples WHERE host_id = ?', [hostId]);
  return Number(row.count);
}

function seedPreviousSample(hostId, receivedMs, rx, tx) {
  world.run(
    `INSERT INTO host_samples
       (host_id, sampled_at, received_ms, ts, cpu_pct, mem_total_bytes, mem_used_bytes,
        disk_total_bytes, disk_used_bytes, net_rx_total_bytes, net_tx_total_bytes,
        load1, load5, load15, uptime_seconds, ip)
     VALUES (?, ?, ?, ?, 9, 8000000000, 3000000000, 100000000000, 25000000000,
             ?, ?, 0.1, 0.2, 0.3, 3000, '192.168.1.10')`,
    [hostId, new Date(receivedMs).toISOString(), receivedMs, Math.floor(receivedMs / 1000), rx, tx],
  );
}

function setHostClock(hostId, { lastSeenMs, lastTs }) {
  world.run('UPDATE hosts SET last_seen_ms = ?, last_ts = ? WHERE id = ?', [
    lastSeenMs,
    lastTs,
    hostId,
  ]);
}

function rawReport({ headers = {}, body, pathname = '/api/host/report', auth = false }) {
  return world.request(pathname, { method: 'POST', auth, headers, body });
}

/** 401 矩阵：无凭据/格式错/随机/管理员 Cookie/query/其他 scheme+头。 */
async function collectUnauthorizedAttempts(tokenA) {
  const ts = Math.floor(Date.now() / 1000);
  const payload = buildReportPayload({ ts });
  return [
    await rawReport({ body: payload }),
    await rawReport({ headers: { authorization: 'Bearer bogus' }, body: payload }),
    await rawReport({ headers: { authorization: `Bearer hk_${'b'.repeat(32)}` }, body: payload }),
    await rawReport({ auth: true, body: payload }),
    await rawReport({ pathname: `/api/host/report?token=${tokenA}`, body: payload }),
    await rawReport({ headers: { authorization: `Basic ${tokenA}` }, body: payload }),
    await rawReport({
      headers: { authorization: `Bearer sk-${'c'.repeat(48)}` },
      body: payload,
    }),
    await rawReport({ headers: { 'x-api-key': tokenA }, body: payload }),
  ];
}

/** 白名单/边界/未知字段用例（全部应 400）。 */
function invalidReportCases(ts) {
  return [
    { ...buildReportPayload({ ts }), host_id: 1 },
    { ...buildReportPayload({ ts }), name: 'other' },
    { ...buildReportPayload({ ts }), token: 'x' },
    { ...buildReportPayload({ ts }), expires_at: '2027-01-01' },
    { ...buildReportPayload({ ts }), tags: ['x'] },
    { ...buildReportPayload({ ts }), constructor: 1 },
    { ...buildReportPayload({ ts: undefined }) },
    buildReportPayload({ ts, cpu_pct: 101 }),
    buildReportPayload({ ts, cpu_pct: -1 }),
    buildReportPayload({ ts, mem_used_bytes: 9_000_000_000 }),
    buildReportPayload({ ts, disk_used_bytes: 200_000_000_000 }),
    buildReportPayload({ ts, os: 'Debian\u0000' }),
    buildReportPayload({ ts, os_version: 'x'.repeat(65) }),
    buildReportPayload({ ts, arch: 'x'.repeat(33) }),
    buildReportPayload({ ts, ip: '127.0.0.1' }),
    buildReportPayload({ ts, ip: 'not-an-ip' }),
    buildReportPayload({ ts, cpu_cores: 0 }),
    buildReportPayload({ ts, cpu_cores: -1 }),
    buildReportPayload({ ts, cpu_cores: 1.5 }),
    buildReportPayload({ ts, cpu_cores: '4' }),
    buildReportPayload({ ts, virt: 'bogus' }),
    buildReportPayload({ ts, virt: 3 }),
    buildReportPayload({ ts, latency_ms: -1 }),
    buildReportPayload({ ts, latency_ms: 60001 }),
    buildReportPayload({ ts, latency_ms: 1.5 }),
    buildReportPayload({ ts, packet_loss_pct: -1 }),
    buildReportPayload({ ts, packet_loss_pct: 101 }),
    buildReportPayload({ ts, packet_loss_pct: 33.33 }),
    buildReportPayload({ ts: ts + 300 }),
    buildReportPayload({ ts: ts - 1200 }),
  ];
}

test('主路径：落库、新字段、速率、曲线与汇总', async () => {
  const host = await createHost('main', { expiresAt: '2027-06-01', tags: ['主力'] });
  assert.equal(host.status, 'pending');
  assert.equal(host.last, null);
  const token = await revealToken(host.id);
  const nowMs = Date.now();
  const ts = Math.floor(nowMs / 1000);

  const accepted = await reportRequest(token, buildReportPayload({ ts }));
  assert.equal(accepted.status, 200, accepted.text);
  assert.deepEqual(accepted.body, { ok: true });
  assert.equal(accepted.headers['cache-control'], 'no-store');
  assert.doesNotMatch(accepted.text, new RegExp(token));

  const latest = world.get(
    'SELECT received_ms FROM host_samples WHERE host_id = ? ORDER BY id DESC LIMIT 1',
    [host.id],
  );
  seedPreviousSample(host.id, Number(latest.received_ms) - 60_000, 94_000, 199_000);
  const list = await world.request('/api/hosts');
  const item = list.body.hosts.find((entry) => entry.id === host.id);
  assert.equal(item.status, 'online');
  assert.equal(item.tokenHint, `hk_••••${token.slice(-4)}`);
  assert.doesNotMatch(list.text, new RegExp(token));
  assert.equal(item.agentVersion, '9.9.9');
  assert.equal(item.last.cpuPct, 10);
  assert.equal(item.last.cpuCores, 4);
  assert.equal(item.last.virt, 'kvm');
  assert.equal(item.last.latencyMs, 12);
  assert.equal(item.last.packetLossPct, 0);
  assert.equal(item.last.ip, '192.168.1.10');
  assert.equal(item.rateDown, 100);
  assert.equal(item.rateUp, 16.7);
  assert.equal(item.series.down.length, 60);
  assert.equal(item.series.up.length, 60);
  assert.deepEqual(
    item.series.down.filter((value) => value !== null),
    [100],
  );
  assert.deepEqual(
    item.series.up.filter((value) => value !== null),
    [16.7],
  );
  assert.equal(item.series.down[0], null);

  assert.equal(list.body.summary.total, 1);
  assert.equal(list.body.summary.online, 1);
  assert.equal(list.body.summary.avgCpu, 10);
  assert.equal(list.body.summary.avgMemory, 40);
  assert.equal(list.body.summary.netDown, 100);
  assert.equal(list.body.summary.netUp, 16.7);

  const columns = world.query('PRAGMA table_info(host_samples)').map((row) => row.name);
  assert.ok(!columns.includes('cpu_cores'));
  assert.ok(!columns.includes('virt'));
  assert.ok(!columns.includes('latency_ms'));
  const stored = world.get('SELECT last_sample_json FROM hosts WHERE id = ?', [host.id]);
  assert.match(stored.last_sample_json, /"cpuCores":4/);
  assert.equal(sampleRowCount(host.id), 2);
});

test('旧采集器载荷兼容：缺 4 个新字段仍 2xx 且显示 null', async () => {
  const host = await createHost('legacy');
  const token = await revealToken(host.id);
  const ts = Math.floor(Date.now() / 1000);
  const accepted = await reportRequest(token, buildReportPayload({ ts }));
  assert.equal(accepted.status, 200);

  const row = world.get('SELECT last_ts FROM hosts WHERE id = ?', [host.id]);
  setHostClock(host.id, { lastSeenMs: Date.now() - 20_000, lastTs: row.last_ts });
  const legacyPayload = buildReportPayload({
    ts: ts + 1,
    cpu_cores: undefined,
    virt: undefined,
    latency_ms: undefined,
    packet_loss_pct: undefined,
    agent_version: undefined,
  });
  const legacy = await reportRequest(token, legacyPayload);
  assert.equal(legacy.status, 200, legacy.text);

  const list = await world.request('/api/hosts');
  const item = list.body.hosts.find((entry) => entry.id === host.id);
  assert.equal(item.last.cpuCores, null);
  assert.equal(item.last.virt, null);
  assert.equal(item.last.latencyMs, null);
  assert.equal(item.last.packetLossPct, null);
});

test('401 矩阵：缺失/格式错/随机/轮换前不存在统一，且不认 Cookie/query', async () => {
  const hostA = await createHost('auth-a');
  const tokenA = await revealToken(hostA.id);
  const hostB = await createHost('auth-b');
  const tokenB = await revealToken(hostB.id);
  const ts = Math.floor(Date.now() / 1000);
  const payload = buildReportPayload({ ts });

  const attempts = await collectUnauthorizedAttempts(tokenA);
  for (const response of attempts) {
    assert.equal(response.status, 401, response.text);
    assert.equal(response.text, attempts[0].text);
    assert.equal(response.headers['www-authenticate'], undefined);
    assert.doesNotMatch(response.text, /main|auth-a|auth-b/);
    assert.doesNotMatch(response.text, new RegExp(`${tokenA}|${tokenB}`));
  }

  const before = world.get('SELECT last_seen_ms FROM hosts WHERE id = ?', [hostA.id]);
  const withHostId = await reportRequest(tokenA, { ...payload, host_id: hostB.id });
  assert.equal(withHostId.status, 400);
  const after = world.get('SELECT last_seen_ms FROM hosts WHERE id = ?', [hostA.id]);
  assert.equal(after.last_seen_ms, before.last_seen_ms);
});

test('白名单/边界/未知字段一律 400 且不改变最后状态', async () => {
  const host = await createHost('bounds');
  const token = await revealToken(host.id);
  const ts = Math.floor(Date.now() / 1000);
  assert.equal((await reportRequest(token, buildReportPayload({ ts }))).status, 200);
  const before = world.get('SELECT last_seen_ms, last_sample_json FROM hosts WHERE id = ?', [
    host.id,
  ]);

  const cases = invalidReportCases(ts);
  for (const payload of cases) {
    const response = await reportRequest(token, payload);
    assert.equal(
      response.status,
      400,
      `${JSON.stringify(payload).slice(0, 80)} -> ${response.text}`,
    );
    assert.doesNotMatch(response.text, new RegExp(token));
  }
  const protoPayload = JSON.stringify({
    ...buildReportPayload({ ts }),
    ['__proto__']: { polluted: true },
  });
  const proto = await world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    rawBody: protoPayload,
  });
  assert.equal(proto.status, 400);
  const arrays = await reportRequest(token, []);
  assert.equal(arrays.status, 400);
  const invalidJson = await world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    rawBody: '{not json',
  });
  assert.equal(invalidJson.status, 400);

  const after = world.get('SELECT last_seen_ms, last_sample_json FROM hosts WHERE id = ?', [
    host.id,
  ]);
  assert.equal(after.last_seen_ms, before.last_seen_ms);
  assert.equal(after.last_sample_json, before.last_sample_json);
});

test('413/415/405 与请求体上限', async () => {
  const host = await createHost('body-limit');
  const token = await revealToken(host.id);
  const ts = Math.floor(Date.now() / 1000);
  const payload = buildReportPayload({ ts });

  const textPlain = await world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' },
    rawBody: JSON.stringify(payload),
  });
  assert.equal(textPlain.status, 415);

  const tooLarge = await world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    rawBody: 'x'.repeat(33 * 1024),
  });
  assert.equal(tooLarge.status, 413);

  for (const method of ['GET', 'HEAD', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    const response = await world.request('/api/host/report', { method, auth: false });
    assert.equal(response.status, 405);
    assert.equal(response.headers.allow, 'POST');
  }
});

test('409 先于 429；同 token 15 秒内 429 带真 Retry-After', async () => {
  const host = await createHost('timing');
  const token = await revealToken(host.id);
  const ts = Math.floor(Date.now() / 1000);
  assert.equal((await reportRequest(token, buildReportPayload({ ts: ts - 1 }))).status, 200);
  const samplesBefore = sampleRowCount(host.id);

  setHostClock(host.id, { lastSeenMs: Date.now() - 5_000, lastTs: ts - 1 });
  const replay = await reportRequest(token, buildReportPayload({ ts: ts - 1 }));
  assert.equal(replay.status, 409);

  const tooFast = await reportRequest(token, buildReportPayload({ ts }));
  assert.equal(tooFast.status, 429);
  const retryAfter = Number(tooFast.headers['retry-after']);
  assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1);
  assert.equal(sampleRowCount(host.id), samplesBefore);

  setHostClock(host.id, { lastSeenMs: Date.now() - 16_000, lastTs: ts - 2 });
  const recovered = await reportRequest(token, buildReportPayload({ ts: ts - 1 }));
  assert.equal(recovered.status, 200, recovered.text);
});

test('Content-Type 允许 application/json; charset=utf-8', async () => {
  const host = await createHost('charset');
  const token = await revealToken(host.id);
  const ts = Math.floor(Date.now() / 1000);
  const response = await world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json; charset=utf-8',
    },
    rawBody: JSON.stringify(buildReportPayload({ ts })),
  });
  assert.equal(response.status, 200, response.text);
  const other = await world.request('/api/host/report', {
    method: 'POST',
    auth: false,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/vnd.api+json',
    },
    rawBody: JSON.stringify(buildReportPayload({ ts: ts + 1 })),
  });
  assert.equal(other.status, 415);

  const deckHost = await createHost('deck-prefix');
  const deckToken = await revealToken(deckHost.id);
  const deck = await world.request('/deck/api/host/report', {
    method: 'POST',
    auth: false,
    headers: { authorization: `Bearer ${deckToken}` },
    body: buildReportPayload({ ts: Math.floor(Date.now() / 1000) }),
  });
  assert.equal(deck.status, 200, deck.text);
});

test('数据库文件不包含完整 token 明文', async () => {
  const host = await createHost('scan');
  const token = await revealToken(host.id);
  const ts = Math.floor(Date.now() / 1000);
  assert.equal((await reportRequest(token, buildReportPayload({ ts }))).status, 200);
  const needle = Buffer.from(token, 'utf8');
  for (const buffer of world.databaseFileBuffers()) {
    assert.equal(buffer.includes(needle), false);
  }
});

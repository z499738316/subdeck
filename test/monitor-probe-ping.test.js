import {
  cleanupWorld,
  createHandlerWorld,
  createScopedStore,
  detectPingCapability,
  ensurePingCapability,
  probePing,
  resetPingCapabilityForTest,
  resetSchedulerForTest,
  runDueMonitors,
  setPingCapabilityForTest,
  store,
  uniqueName,
} from './helpers/monitor-services-world.js';
import assert from 'node:assert/strict';
import test from 'node:test';

function schedulerDeps(probes) {
  return { probes, store: createScopedStore(), notify: async () => ({ result: 'none' }) };
}

test('Ping 探测：成功/失败/超时/无权限注入', async () => {
  setPingCapabilityForTest({ supported: true });
  const captured = [];
  const runner = async (input) => {
    captured.push(input);
    return { ok: true, responseMs: 7 };
  };
  const ok = await probePing('172.16.0.9', {
    timeoutMs: 1000,
    deps: { binary: '/bin/ping', pingRunner: runner },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.responseMs, 7);
  assert.equal(captured[0].ip, '172.16.0.9');
  assert.equal(captured[0].family, 4);
  const failed = await probePing('172.16.0.9', {
    timeoutMs: 1000,
    deps: { binary: '/bin/ping', pingRunner: async () => ({ ok: false, errorType: 'timeout' }) },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.errorType, 'timeout');
  const denied = await probePing('172.16.0.9', {
    timeoutMs: 1000,
    deps: { binary: '/bin/ping', pingRunner: async () => ({ ok: false, unsupported: true }) },
  });
  assert.equal(denied.unsupported, true);
});

test('Ping 目标限制：回环/元数据/受禁地址不执行 ping', async () => {
  setPingCapabilityForTest({ supported: true });
  let runs = 0;
  const deps = { binary: '/bin/ping', pingRunner: async () => ((runs += 1), { ok: true }) };
  for (const target of [
    '127.0.0.1',
    '169.254.169.254',
    '::1',
    '0.0.0.0',
    'metadata.google.internal',
  ]) {
    const result = await probePing(target, { timeoutMs: 500, deps });
    assert.equal(result.ok, false, `${target} 不应执行`);
    assert.equal(result.errorType, 'blocked_target');
  }
  assert.equal(runs, 0);
});

test('Ping 能力检测：二进制缺失/权限/成功与 60 秒缓存', async () => {
  resetPingCapabilityForTest();
  const missing = await detectPingCapability({ resolveBinary: () => null });
  assert.equal(missing.supported, false);
  assert.equal(missing.reason, 'missing');
  resetPingCapabilityForTest();
  const denied = await detectPingCapability({
    resolveBinary: () => '/bin/ping',
    pingRunner: async () => ({ ok: false, unsupported: true }),
  });
  assert.equal(denied.supported, false);
  assert.equal(denied.reason, 'permission');
  resetPingCapabilityForTest();
  let runs = 0;
  const runner = async () => {
    runs += 1;
    return { ok: true, responseMs: 1 };
  };
  const first = await ensurePingCapability({
    resolveBinary: () => '/bin/ping',
    pingRunner: runner,
  });
  const second = await ensurePingCapability({
    resolveBinary: () => '/bin/ping',
    pingRunner: runner,
  });
  assert.equal(first.supported, true);
  assert.equal(second.supported, true);
  assert.equal(runs, 1, '60 秒内复用缓存');
  resetPingCapabilityForTest();
});

test('Ping 能力不可用：新增返回 400，已有项 unsupported 不判离线，恢复后自动恢复', async () => {
  resetSchedulerForTest();
  const world = createHandlerWorld();
  const httpName = uniqueName('ping-http');
  const pingName = uniqueName('ping-target');
  try {
    setPingCapabilityForTest({ supported: true });
    const httpResponse = await world.call('handleCreateMonitor', {
      body: { name: httpName, type: 'http', target: 'http://172.16.0.9/x' },
    });
    assert.equal(httpResponse.status, 201);
    const pingResponse = await world.call('handleCreateMonitor', {
      body: { name: pingName, type: 'ping', target: '172.16.0.9' },
    });
    assert.equal(pingResponse.status, 201);
    const pingId = pingResponse.json().monitor.id;
    setPingCapabilityForTest({ supported: false, reason: 'missing' });
    const rejected = await world.call('handleCreateMonitor', {
      body: { name: uniqueName('ping-new'), type: 'ping', target: '172.16.0.9' },
    });
    assert.equal(rejected.status, 400);
    assert.match(rejected.json().error.message, /不支持 Ping/);
    const probes = {
      http: async () => ({ ok: true, responseMs: 3, errorType: '', httpStatus: 200 }),
      ping: async () => ({ ok: true, responseMs: 2, errorType: '' }),
    };
    let run = await runDueMonitors({ deps: schedulerDeps(probes) });
    await Promise.all(run.tasks);
    assert.equal(store.getMonitorRow(pingId).status, 'unsupported');
    assert.equal(store.listRecentHeartbeats(pingId).length, 0);
    setPingCapabilityForTest({ supported: true });
    run = await runDueMonitors({ deps: schedulerDeps(probes) });
    await Promise.all(run.tasks);
    assert.equal(store.getMonitorRow(pingId).status, 'up');
    assert.equal(store.listRecentHeartbeats(pingId).length, 1);
  } finally {
    resetPingCapabilityForTest();
    resetSchedulerForTest();
    cleanupWorld();
  }
});

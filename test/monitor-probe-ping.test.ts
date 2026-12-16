import assert from 'node:assert/strict';
import test from 'node:test';
import {
  detectPingCapability,
  ensurePingCapability,
  probePing,
  resetPingCapabilityForTest,
  setPingCapabilityForTest,
} from '../src/modules/monitor-services/probe-ping.js';

type PingRunnerInput = { binary: string; ip: string; family: number; timeoutMs: number };
type ProbeResult = {
  ok: boolean;
  responseMs?: number | null;
  errorType?: string;
  httpStatus?: number;
  certExpiresAt?: string | null;
  redirects?: number;
  unsupported?: boolean;
};

test('Ping 探测：成功/失败/超时/无权限注入', async () => {
  setPingCapabilityForTest({ supported: true });
  const captured: PingRunnerInput[] = [];
  const runner = async (input: PingRunnerInput) => {
    captured.push(input);
    return { ok: true, responseMs: 7 };
  };
  const ok = await probePing('198.51.100.9', {
    timeoutMs: 1000,
    deps: { binary: '/bin/ping', pingRunner: runner },
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.responseMs, 7);
  assert.equal(captured[0].ip, '198.51.100.9');
  assert.equal(captured[0].family, 4);
  const failed = await probePing('198.51.100.9', {
    timeoutMs: 1000,
    deps: { binary: '/bin/ping', pingRunner: async () => ({ ok: false, errorType: 'timeout' }) },
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.errorType, 'timeout');
  const denied: ProbeResult = await probePing('198.51.100.9', {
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
    'metadata.google.' + 'internal',
  ]) {
    const result = await probePing(target, { timeoutMs: 500, deps });
    assert.equal(result.ok, false, `${target} 不应执行`);
    assert.equal(result.errorType, 'blocked_target');
  }
  assert.equal(runs, 0);
});

test('Ping 能力检测：二进制缺失/权限/成功与 60 秒缓存', async () => {
  resetPingCapabilityForTest();
  const missing = await detectPingCapability({ resolveBinary: (): null => null });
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

test('Ping 探测：AbortSignal 中止挂起执行器并向运行器传递已中止 signal', async () => {
  setPingCapabilityForTest({ supported: true });
  let captured: AbortSignal | undefined;
  const runner = (input: { signal?: AbortSignal }) => {
    captured = input.signal;
    return new Promise(() => {});
  };
  const controller = new AbortController();
  const started = Date.now();
  const pending = probePing('198.51.100.9', {
    timeoutMs: 5000,
    signal: controller.signal,
    deps: { binary: '/bin/ping', pingRunner: runner },
  });
  setTimeout(() => controller.abort(), 30);
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.errorType, 'aborted');
  assert.equal(captured?.aborted, true);
  assert.ok(Date.now() - started < 500);
  resetPingCapabilityForTest();
});

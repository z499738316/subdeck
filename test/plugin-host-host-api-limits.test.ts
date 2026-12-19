import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createPluginHostAuditLogger } from '../src/modules/plugin-host/audit.js';
import { dispatchHostApi } from '../src/modules/plugin-host/host-api.js';
import type { HostApiContext, HostApiPluginIdentity } from '../src/modules/plugin-host/host-api.js';
import { kvDelete, kvGet, kvList, kvSet } from '../src/modules/plugin-host/kv.js';
import {
  createPluginHostContext,
  type PluginHostTestContext,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

interface DispatchHarness {
  ctx: HostApiContext;
  audits: Array<JsonRecord>;
  logs: Array<Record<string, unknown>>;
  notifications: Array<Record<string, unknown>>;
  httpCalls: Array<Record<string, unknown>>;
  setHttpImpl(fn: (params: Record<string, unknown>) => Promise<unknown>): void;
  call(method: string, params?: Record<string, unknown>): Promise<unknown>;
  identity: HostApiPluginIdentity;
}

function harnessIdentity(id: string): HostApiPluginIdentity {
  return {
    id,
    version: '1.0.0',
    permissions: {
      network: ['example.com'],
      allowPrivateNetwork: false,
      publicHttp: false,
      hostApi: [
        'config.read',
        'storage.kv',
        'http.request',
        'subscriptions.read',
        'subscriptions.write',
        'subscriptions.content.write',
        'aggregates.read',
        'aggregates.write',
        'resources.read',
        'notifications.emit',
        'log.write',
      ],
    },
  } as unknown as HostApiPluginIdentity;
}

function createHarness(host: PluginHostTestContext, id = 'zz-rl'): DispatchHarness {
  const audits: DispatchHarness['audits'] = [];
  const logs: DispatchHarness['logs'] = [];
  const notifications: DispatchHarness['notifications'] = [];
  const httpCalls: DispatchHarness['httpCalls'] = [];
  let httpImpl: (params: Record<string, unknown>) => Promise<unknown> = async () => ({
    status: 200,
  });
  const audit = createPluginHostAuditLogger({
    auditWriter: { write: (entry) => audits.push(entry as JsonRecord) },
    clock: host.clock.now,
  });
  const ctx = {
    db: host.db,
    dataDir: host.dataDir,
    clock: host.clock.now,
    audit,
    logManager: { write: (...args: unknown[]) => logs.push({ args }) },
    getStoredConfig: () => ({ values: {}, secrets: {} }),
    httpClient: {
      request: (_permissions: unknown, params: Record<string, unknown>) => {
        httpCalls.push(params);
        return httpImpl(params);
      },
    },
    notify: {
      emit: async (input: Record<string, unknown>) => {
        notifications.push(input);
        return { matched: 1, queued: 1 };
      },
    },
    rateBuckets: new Map(),
    auditThrottle: new Map(),
    httpInflight: new Map(),
  } as unknown as HostApiContext;
  const identity = harnessIdentity(id);
  return {
    ctx,
    audits,
    logs,
    notifications,
    httpCalls,
    setHttpImpl(fn) {
      httpImpl = fn;
    },
    call: (method, params = {}) => dispatchHostApi(ctx, identity, method, params),
    identity,
  };
}

function isCode(status: number, code: string) {
  return (err: unknown) => {
    const error = err as { status?: number; extra?: { code?: string } };
    return error?.status === status && error?.extra?.code === code;
  };
}

test('宿主 API 限流：读 600/写 60/通知 30/日志 600/出站 120 每分钟，窗口重置', async (t) => {
  const host = await createPluginHostContext(t);
  const h = createHarness(host, 'zz-rl');
  for (let i = 0; i < 600; i += 1) await h.call('storage.kv.get', { key: 'k' });
  await assert.rejects(() => h.call('storage.kv.get', { key: 'k' }), isCode(429, 'rate_limited'));
  assert.ok(
    h.audits.some(
      (row) => row.action === 'plugin_host.api_denied' && row.detail.reason === 'rate_limited',
    ),
  );
  host.clock.advance(60_001);
  await h.call('storage.kv.get', { key: 'k' });
  for (let i = 0; i < 60; i += 1) await h.call('storage.kv.set', { key: `k${i}`, value: i });
  await assert.rejects(
    () => h.call('storage.kv.set', { key: 'k60', value: 60 }),
    isCode(429, 'rate_limited'),
  );
});

test('宿主 API 限流：通知 30、日志 600、出站 120 与并发 ≤8', async (t) => {
  const host = await createPluginHostContext(t);
  const h = createHarness(host, 'zz-rl2');
  for (let i = 0; i < 30; i += 1) await h.call('notifications.emit', { title: 't', message: 'm' });
  await assert.rejects(
    () => h.call('notifications.emit', { title: 't', message: 'm' }),
    isCode(429, 'rate_limited'),
  );
  assert.equal(h.notifications.length, 30);
  for (let i = 0; i < 600; i += 1) await h.call('log.write', { level: 'info', message: 'm' });
  await assert.rejects(
    () => h.call('log.write', { level: 'info', message: 'm' }),
    isCode(429, 'rate_limited'),
  );
  assert.equal(h.logs.length, 600);
  for (let i = 0; i < 120; i += 1) await h.call('http.request', { url: 'https://example.com/' });
  await assert.rejects(
    () => h.call('http.request', { url: 'https://example.com/' }),
    isCode(429, 'rate_limited'),
  );
});

test('宿主 API 出站并发上限 8：8 个进行中时第 9 个 rate_limited，完成后可继续', async (t) => {
  const host = await createPluginHostContext(t);
  const h = createHarness(host, 'zz-rl3');
  const releases: Array<() => void> = [];
  h.setHttpImpl(() => new Promise((resolve) => releases.push(() => resolve({ status: 200 }))));
  const inflight = Array.from({ length: 8 }, () =>
    h.call('http.request', { url: 'https://example.com/' }),
  );
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(
    () => h.call('http.request', { url: 'https://example.com/' }),
    isCode(429, 'rate_limited'),
  );
  for (const release of releases) release();
  await Promise.all(inflight);
  assert.equal(h.httpCalls.length, 8);
  h.setHttpImpl(async () => ({ status: 201 }));
  const after = await h.call('http.request', { url: 'https://example.com/' });
  assert.deepEqual(after, { status: 201 });
});

test('api_denied 按插件+方法限频 1 条/60s，未知方法与未知权限均拒绝且不记参数', async (t) => {
  const host = await createPluginHostContext(t);
  const h = createHarness(host, 'zz-deny');
  await assert.rejects(
    () => h.call('raw.evil', { secret: 'S1' }),
    isCode(403, 'permission_denied'),
  );
  await assert.rejects(
    () => h.call('raw.evil', { secret: 'S2' }),
    isCode(403, 'permission_denied'),
  );
  const denied = () => h.audits.filter((row) => row.action === 'plugin_host.api_denied');
  assert.equal(denied().length, 1);
  assert.equal(denied()[0].detail.reason, 'unknown_method');
  assert.equal(JSON.stringify(denied()[0]).includes('S1'), false);
  host.clock.advance(60_001);
  await assert.rejects(() => h.call('raw.evil', {}), isCode(403, 'permission_denied'));
  assert.equal(denied().length, 2);
  const limited = {
    ...h.identity,
    permissions: {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['config.read'],
      publicHttp: false,
    },
  } as unknown as HostApiPluginIdentity;
  await assert.rejects(
    () => dispatchHostApi(h.ctx, limited, 'subscriptions.list', {}),
    isCode(403, 'permission_denied'),
  );
  const last = denied().at(-1) as JsonRecord;
  assert.equal(last.detail.method, 'subscriptions.list');
  assert.equal(last.detail.reason, 'permission_denied');
});

test('KV 模块：键/值/总量/数量上限、前缀排序、命名空间隔离与 0600 落盘', async (t) => {
  const host = await createPluginHostContext(t);
  for (const bad of ['', 'has space', 'a/b', 'x'.repeat(129), '中文']) {
    assert.throws(() => kvSet(host.dataDir, 'zz-kv-a', bad, 1), isCode(422, 'invalid_params'));
  }
  const maxStr = 'a'.repeat(65_536 - 2);
  kvSet(host.dataDir, 'zz-kv-a', 'max', maxStr);
  assert.equal(kvGet(host.dataDir, 'zz-kv-a', 'max'), maxStr);
  assert.throws(
    () => kvSet(host.dataDir, 'zz-kv-a', 'over', `${maxStr}a`),
    isCode(422, 'invalid_params'),
  );
  assert.throws(
    () => kvSet(host.dataDir, 'zz-kv-a', 'undef', undefined),
    isCode(422, 'invalid_params'),
  );
  assert.throws(() => kvDelete(host.dataDir, 'zz-kv-a', 'bad key'), isCode(422, 'invalid_params'));
  kvSet(host.dataDir, 'zz-kv-a', 'alpha:1', 1);
  kvSet(host.dataDir, 'zz-kv-a', 'alpha:2', 2);
  kvSet(host.dataDir, 'zz-kv-a', 'beta', 3);
  assert.deepEqual(kvList(host.dataDir, 'zz-kv-a', 'alpha'), ['alpha:1', 'alpha:2']);
  assert.deepEqual(kvList(host.dataDir, 'zz-kv-a'), ['alpha:1', 'alpha:2', 'beta', 'max']);
  assert.equal(kvGet(host.dataDir, 'zz-kv-b', 'beta'), null);
  assert.equal(kvDelete(host.dataDir, 'zz-kv-a', 'beta'), true);
  assert.equal(kvDelete(host.dataDir, 'zz-kv-a', 'beta'), false);
  assert.throws(
    () => kvList(host.dataDir, 'zz-kv-a', 'x'.repeat(129)),
    isCode(422, 'invalid_params'),
  );
  const file = path.join(host.dataDir, 'plugins-data', 'zz-kv-a', 'kv.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('KV 模块：1000 键与 1 MiB 总量上限', async (t) => {
  const host = await createPluginHostContext(t);
  for (let i = 0; i < 1000; i += 1) kvSet(host.dataDir, 'zz-kv-count', `k${i}`, i);
  assert.equal(kvList(host.dataDir, 'zz-kv-count').length, 1000);
  assert.throws(
    () => kvSet(host.dataDir, 'zz-kv-count', 'k1000', 1000),
    isCode(422, 'invalid_params'),
  );
  const chunk = 'b'.repeat(62_000);
  for (let i = 0; i < 16; i += 1) kvSet(host.dataDir, 'zz-kv-total', `c${i}`, chunk);
  assert.throws(
    () => kvSet(host.dataDir, 'zz-kv-total', 'c16', chunk),
    isCode(422, 'invalid_params'),
  );
});

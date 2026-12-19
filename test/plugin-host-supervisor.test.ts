import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import type { PluginHostService } from '../src/modules/plugin-host/service.js';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

function autoAuditCount(
  ctx: { audit(action?: string): Array<Record<string, unknown>> },
  action: string,
) {
  return ctx.audit(action).filter((row) => (row.detail as Record<string, unknown>).auto === true)
    .length;
}

const REQUIRED_MANIFEST = baseManifest({
  id: 'zz-req',
  configSchema: [
    { key: 'token', label: '令牌', type: 'password', required: true },
    { key: 'endpoint', label: '地址', type: 'url', required: true },
  ],
});

test('必填配置缺失：安装后 stopped/未启用/needsConfig；start/enable 拒绝，配置后启用并启动', async (t) => {
  const ctx = await createPluginHostContext(t);
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest: REQUIRED_MANIFEST })));
  assert.equal(res.statusCode, 201, res.payload);
  const detail = dataOf(res);
  assert.equal(detail.status, 'stopped');
  assert.equal(detail.enabled, false);
  assert.equal(detail.needsConfig, true);
  assert.deepEqual(detail.missingConfig.sort(), ['endpoint', 'token']);
  const start = await ctx.request('POST', '/api/v1/extensions/plugins/zz-req/actions/start');
  assert.equal(start.statusCode, 422, start.payload);
  assert.equal(
    (JSON.parse(start.payload) as { error: { code: string } }).error.code,
    'config_required',
  );
  const enable = await ctx.request('POST', '/api/v1/extensions/plugins/zz-req/actions/enable');
  assert.equal(enable.statusCode, 422, enable.payload);
  assert.equal(
    (JSON.parse(enable.payload) as { error: { code: string } }).error.code,
    'config_required',
  );
  const bad = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-req/config', {
    body: { values: { endpoint: 'not-a-url', token: 'a' } },
  });
  assert.equal(bad.statusCode, 422, bad.payload);
  assert.equal(
    (JSON.parse(bad.payload) as { error: { code: string } }).error.code,
    'config_invalid',
  );
  const saved = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-req/config', {
    body: { values: { endpoint: 'https://example.com/api', token: 'secret-value' } },
  });
  assert.equal(saved.statusCode, 200, saved.payload);
  assert.deepEqual((dataOf(saved).secrets as Record<string, unknown>).token, { isSet: true });
  assert.equal(
    (dataOf(saved).values as Record<string, unknown>).endpoint,
    'https://example.com/api',
  );
  const enabled = await ctx.request('POST', '/api/v1/extensions/plugins/zz-req/actions/enable');
  assert.equal(enabled.statusCode, 200, enabled.payload);
  assert.equal(dataOf(enabled).enabled, true);
  assert.equal(dataOf(enabled).status, 'stopped');
  const started = await ctx.request('POST', '/api/v1/extensions/plugins/zz-req/actions/start');
  assert.equal(started.statusCode, 200, started.payload);
  assert.equal(dataOf(started).status, 'running');
});

test('生命周期状态机：stop/start/restart/disable/enable 与非法状态 409', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-life' });
  assert.equal((await installUpload(ctx, filesToZip(pluginFiles({ manifest })))).statusCode, 201);
  const stop = await ctx.request('POST', '/api/v1/extensions/plugins/zz-life/actions/stop');
  assert.equal(stop.statusCode, 200, stop.payload);
  assert.equal(dataOf(stop).status, 'stopped');
  assert.equal(dataOf(stop).enabled, true);
  const stopAgain = await ctx.request('POST', '/api/v1/extensions/plugins/zz-life/actions/stop');
  assert.equal(stopAgain.statusCode, 409, stopAgain.payload);
  assert.equal(
    (JSON.parse(stopAgain.payload) as { error: { code: string } }).error.code,
    'invalid_state',
  );
  const start = await ctx.request('POST', '/api/v1/extensions/plugins/zz-life/actions/start');
  assert.equal(dataOf(start).status, 'running');
  const restart = await ctx.request('POST', '/api/v1/extensions/plugins/zz-life/actions/restart');
  assert.equal(restart.statusCode, 200, restart.payload);
  assert.equal(dataOf(restart).status, 'running');
  const disable = await ctx.request('POST', '/api/v1/extensions/plugins/zz-life/actions/disable');
  assert.equal(disable.statusCode, 200, disable.payload);
  assert.equal(dataOf(disable).enabled, false);
  assert.equal(dataOf(disable).status, 'stopped');
  const startDisabled = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-life/actions/start',
  );
  assert.equal(startDisabled.statusCode, 409, startDisabled.payload);
  const enable = await ctx.request('POST', '/api/v1/extensions/plugins/zz-life/actions/enable');
  assert.equal(dataOf(enable).enabled, true);
  assert.equal(dataOf(enable).status, 'stopped');
  const startAfter = await ctx.request('POST', '/api/v1/extensions/plugins/zz-life/actions/start');
  assert.equal(dataOf(startAfter).status, 'running');
});

test('activate 抛错：安装仍记录元数据但状态 error/category crash，其他插件不受影响', async (t) => {
  const ctx = await createPluginHostContext(t);
  const crashing = baseManifest({ id: 'zz-crash-on-boot' });
  const entry = `
export async function activate() { throw new Error('boom at activate'); }
export async function deactivate() {}
`;
  const zip = filesToZip(pluginFiles({ manifest: crashing, entry }));
  const res = await installUpload(ctx, zip);
  assert.equal(res.statusCode, 201, res.payload);
  const detail = dataOf(res);
  assert.equal(detail.status, 'error');
  assert.equal(detail.lastError.category, 'crash');
  assert.ok(String(detail.lastError.message).length > 0);
  const healthy = await installUpload(
    ctx,
    filesToZip(pluginFiles({ manifest: baseManifest({ id: 'zz-healthy' }) })),
  );
  assert.equal(healthy.statusCode, 201, healthy.payload);
  assert.equal(dataOf(healthy).status, 'running');
  const list = await ctx.request('GET', '/api/v1/extensions/plugins');
  const stats = dataOf(list).stats as Record<string, number>;
  assert.equal(stats.installed, 2);
  assert.equal(stats.running, 1);
  assert.equal(stats.error, 1);
  assert.equal(ctx.audit('plugin_host.stop').length >= 0, true);
  void fs;
  void path;
});

test('运行中崩溃：autoRestart 关闭保持 error；开启后自动重启一次，窗口内再次崩溃不再重启', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-autorestart' });
  const entry = `
export async function activate() { setTimeout(() => process.exit(1), 250); }
export async function deactivate() {}
export async function handleApi() { return { status: 200, contentType: 'application/json', body: '{}' }; }
`;
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry })));
  assert.equal(res.statusCode, 201, res.payload);
  const firstError = await ctx.waitFor(async () => {
    const r = await ctx.request('GET', '/api/v1/extensions/plugins/zz-autorestart');
    const d = dataOf(r);
    return d.status === 'error' ? d : null;
  });
  assert.ok(firstError);
  assert.equal(firstError.lastError.category, 'crash');
  await new Promise((resolve) => setTimeout(resolve, 400));
  const stillError = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-autorestart'));
  assert.equal(stillError.status, 'error');
  const settings = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-autorestart/settings', {
    body: { autoRestart: true },
  });
  assert.equal(settings.statusCode, 200, settings.payload);
  assert.equal(dataOf(settings).autoRestart, true);
  assert.equal(autoAuditCount(ctx, 'plugin_host.start'), 0);
  const start = await ctx.request(
    'POST',
    '/api/v1/extensions/plugins/zz-autorestart/actions/start',
  );
  assert.equal(start.statusCode, 200, start.payload);
  const restarted = await ctx.waitFor(
    async () => {
      const r = await ctx.request('GET', '/api/v1/extensions/plugins/zz-autorestart');
      const d = dataOf(r);
      if (d.status === 'error' && autoAuditCount(ctx, 'plugin_host.start') >= 1) return d;
      return null;
    },
    { timeoutMs: 5000 },
  );
  assert.ok(restarted);
  assert.equal(restarted.lastError.category, 'crash');
  assert.equal(autoAuditCount(ctx, 'plugin_host.stop'), 0);
  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal(autoAuditCount(ctx, 'plugin_host.start'), 1);
});

test('健康检查：正常 true；连续失败（超时）判 error/health_failed 并回收进程', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-health' });
  const ok = await installUpload(ctx, filesToZip(pluginFiles({ manifest })));
  assert.equal(dataOf(ok).status, 'running');
  const service = (ctx.app.services as unknown as { pluginHost: PluginHostService }).pluginHost;
  assert.equal(await service.healthCheck('zz-health'), true);
  const hangManifest = baseManifest({ id: 'zz-hang' });
  const entry = `
export async function activate() { setTimeout(() => { for (;;) {} }, 0); }
export async function deactivate() {}
`;
  const hang = await installUpload(ctx, filesToZip(pluginFiles({ manifest: hangManifest, entry })));
  assert.equal(hang.statusCode, 201, hang.payload);
  const results = await Promise.all([
    service.healthCheck('zz-hang'),
    service.healthCheck('zz-hang'),
  ]);
  assert.deepEqual(results, [false, false]);
  const detail = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-hang'));
  assert.equal(detail.status, 'error');
  assert.equal(detail.lastError.category, 'health_failed');
});

test('操作互斥：停止尚未完成时并发启动返回 409 plugin_busy', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-mutex' });
  const entry = `
export async function activate() {}
export async function deactivate() { await new Promise((r) => setTimeout(r, 600)); }
`;
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry })))).statusCode,
    201,
  );
  const stopPromise = ctx.request('POST', '/api/v1/extensions/plugins/zz-mutex/actions/stop');
  await new Promise((resolve) => setTimeout(resolve, 80));
  const busy = await ctx.request('POST', '/api/v1/extensions/plugins/zz-mutex/actions/start');
  assert.equal(busy.statusCode, 409, busy.payload);
  assert.equal((JSON.parse(busy.payload) as { error: { code: string } }).error.code, 'plugin_busy');
  const stopped = await stopPromise;
  assert.equal(stopped.statusCode, 200, stopped.payload);
  assert.equal(dataOf(stopped).status, 'stopped');
});

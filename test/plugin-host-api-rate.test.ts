import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  uiManifest,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

function errorOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { error: JsonRecord }).error;
}

function isRateLimited(res: { statusCode: number; payload: string }): boolean {
  if (res.statusCode !== 429) return false;
  const err = errorOf(res);
  return err.code === 'rate_limited' && Boolean(err.requestId);
}

test('限流：重型接口 10/60s/IP 超出 429 rate_limited 且 no-store/retry-after', async (t) => {
  const ctx = await createPluginHostContext(t);
  const ip = '198.51.100.101';
  for (let i = 0; i < 10; i += 1) {
    const res = await ctx.request('POST', '/api/v1/extensions/plugins/preview', {
      body: { sourceKind: 'git', repoUrl: 'https://example.invalid/repo' },
      remoteAddress: ip,
    });
    assert.ok([404, 422].includes(res.statusCode), `${i}: ${res.statusCode} ${res.payload}`);
  }
  const limited = await ctx.request('POST', '/api/v1/extensions/plugins/preview', {
    body: { sourceKind: 'git', repoUrl: 'https://example.invalid/repo' },
    remoteAddress: ip,
  });
  assert.equal(limited.statusCode, 429, limited.payload);
  assert.equal(isRateLimited(limited), true);
  assert.equal(limited.headers['cache-control'], 'no-store');
  assert.ok(limited.headers['retry-after']);
  const otherIp = await ctx.request('POST', '/api/v1/extensions/plugins/preview', {
    body: { sourceKind: 'git', repoUrl: 'https://example.invalid/repo' },
    remoteAddress: '198.51.100.102',
  });
  assert.notEqual(otherIp.statusCode, 429);
  const list = await ctx.request('GET', '/api/v1/extensions/plugins', { remoteAddress: ip });
  assert.equal(list.statusCode, 200, 'GET 不受重型写限流影响');
});

test('限流：其他写操作 30/60s/IP 超出 429；不同路由/方法桶独立', async (t) => {
  const ctx = await createPluginHostContext(t);
  const ip = '198.51.100.111';
  for (let i = 0; i < 30; i += 1) {
    const res = await ctx.request('POST', '/api/v1/extensions/plugins/zz-none/actions/start', {
      remoteAddress: ip,
    });
    assert.equal(res.statusCode, 404, `${i}: ${res.payload}`);
  }
  const limited = await ctx.request('POST', '/api/v1/extensions/plugins/zz-none/actions/start', {
    remoteAddress: ip,
  });
  assert.equal(limited.statusCode, 429, limited.payload);
  assert.equal(isRateLimited(limited), true);
  const stop = await ctx.request('POST', '/api/v1/extensions/plugins/zz-none/actions/stop', {
    remoteAddress: ip,
  });
  assert.equal(stop.statusCode, 404, '不同 action 路由桶独立');
});

test('限流：ui-token 60/60s/IP 与列表延迟/统计', async (t) => {
  const ctx = await createPluginHostContext(t);
  const ui = uiManifest({ id: 'zz-rate-ui' });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest: ui })))).statusCode,
    201,
  );
  const ip = '198.51.100.121';
  for (let i = 0; i < 60; i += 1) {
    const res = await ctx.request('GET', '/api/v1/extensions/plugins/zz-rate-ui/ui-token', {
      remoteAddress: ip,
    });
    assert.equal(res.statusCode, 200, `${i}: ${res.payload}`);
  }
  const limited = await ctx.request('GET', '/api/v1/extensions/plugins/zz-rate-ui/ui-token', {
    remoteAddress: ip,
  });
  assert.equal(limited.statusCode, 429, limited.payload);
  assert.equal(isRateLimited(limited), true);
  assert.equal(limited.headers['cache-control'], 'no-store');
  const started = performance.now();
  const list = await ctx.request('GET', '/api/v1/extensions/plugins', {
    remoteAddress: '198.51.100.122',
  });
  const elapsed = performance.now() - started;
  assert.equal(list.statusCode, 200, list.payload);
  assert.ok(elapsed < 200, `列表耗时 ${elapsed.toFixed(1)}ms`);
  const data = (JSON.parse(list.payload) as { data: JsonRecord }).data;
  assert.equal(data.stats.installed, 1);
  assert.equal(data.stats.running, 1);
});

test('列表统计：安装/运行/停止/异常/需配置/更新可用的聚合统计', async (t) => {
  const ctx = await createPluginHostContext(t);
  const ids = ['zz-stat-run', 'zz-stat-stop', 'zz-stat-err', 'zz-stat-cfg'];
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest: baseManifest({ id: ids[0] }) }))))
      .statusCode,
    201,
  );
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest: baseManifest({ id: ids[1] }) }))))
      .statusCode,
    201,
  );
  assert.equal(
    (await ctx.request('POST', `/api/v1/extensions/plugins/${ids[1]}/actions/stop`)).statusCode,
    200,
  );
  const crash =
    'export async function activate() { throw new Error("x"); }\nexport async function deactivate() {}\n';
  assert.equal(
    (
      await installUpload(
        ctx,
        filesToZip(pluginFiles({ manifest: baseManifest({ id: ids[2] }), entry: crash })),
      )
    ).statusCode,
    201,
  );
  const required = baseManifest({
    id: ids[3],
    configSchema: [{ key: 'url', label: '地址', type: 'url', required: true }],
  });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest: required })))).statusCode,
    201,
  );
  const res = await ctx.request('GET', '/api/v1/extensions/plugins');
  assert.equal(res.statusCode, 200, res.payload);
  const data = (JSON.parse(res.payload) as { data: JsonRecord }).data;
  assert.deepEqual(data.stats, {
    installed: 4,
    running: 1,
    stopped: 2,
    updatable: 0,
    error: 1,
    needsConfig: 1,
  });
  const items = data.items as Array<JsonRecord>;
  const stopped = items.find((item) => item.id === ids[1]);
  assert.equal(stopped?.status, 'stopped');
  const err = items.find((item) => item.id === ids[2]);
  assert.equal(err?.status, 'error');
  assert.equal(err?.lastError?.category, 'crash');
  const cfg = items.find((item) => item.id === ids[3]);
  assert.equal(cfg?.needsConfig, true);
  assert.equal(cfg?.enabled, false);
});

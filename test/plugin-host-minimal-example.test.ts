import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  MINIMAL_UI,
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  uploadUpgrade,
  type HostCtx,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

const EXAMPLE_ENTRY = `
let config = null;
export async function activate(host) {
  config = await host.config.get();
  await host.log.write({ level: 'info', message: 'example token=' + config.token });
}
export async function handleApi(request) {
  return {
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ok: true,
      hasToken: Boolean(config && config.token),
      path: request.path,
    }),
  };
}
export async function deactivate() {}
`;

const EXAMPLE_TOKEN = 'EXAMPLE-MINIMAL-SECRET-42';

function exampleManifest(version = '1.0.0') {
  return baseManifest({
    id: 'zz-example-hello',
    name: '示例小插件',
    version,
    description: '最小示例：ui/菜单/密码配置/host.v1 调用/日志',
    ui: { entry: 'ui/index.html' },
    menu: { label: '示例插件', icon: 'puzzle' },
    permissions: { network: [], allowPrivateNetwork: false, hostApi: ['config.read', 'log.write'] },
    configSchema: [{ key: 'token', label: '令牌', type: 'password', required: true }],
    configReload: 'restart',
  });
}

function zipOf(version = '1.0.0'): Buffer {
  return filesToZip(
    pluginFiles({
      manifest: exampleManifest(version),
      entry: EXAMPLE_ENTRY,
      uiHtml: MINIMAL_UI,
    }),
  );
}

async function readJson(
  ctx: HostCtx,
  method: string,
  url: string,
  options: { body?: unknown; token?: string; noCookie?: boolean } = {},
) {
  const res = await ctx.request(method, url, options);
  return {
    status: res.statusCode,
    payload: res.payload,
    headers: res.headers,
    data: JSON.parse(res.payload).data,
  };
}

test('最小示例插件：预览/安装/需配置/配置/启动/菜单与页面/宿主 API/日志脱敏/升级回滚/卸载', async (t) => {
  const ctx = await createPluginHostContext(t);
  const installed = await installUpload(ctx, zipOf());
  assert.equal(installed.statusCode, 201, installed.payload);
  const detail = JSON.parse(installed.payload).data as JsonRecord;
  assert.equal(detail.status, 'stopped');
  assert.equal(detail.enabled, false);
  assert.equal(detail.needsConfig, true);
  assert.equal(detail.hasUi, true);
  await configureAndStart(ctx);
  const token = await checkUiAndApi(ctx);
  await assertLogsAndVersions(ctx, token);
});

async function configureAndStart(ctx: HostCtx): Promise<void> {
  const saved = await readJson(ctx, 'PUT', '/api/v1/extensions/plugins/zz-example-hello/config', {
    body: { values: { token: EXAMPLE_TOKEN } },
  });
  assert.equal(saved.status, 200, saved.payload);
  assert.equal(JSON.stringify(saved.data).includes(EXAMPLE_TOKEN), false);
  assert.equal(
    (await ctx.request('POST', '/api/v1/extensions/plugins/zz-example-hello/actions/enable'))
      .statusCode,
    200,
  );
  const started = await readJson(
    ctx,
    'POST',
    '/api/v1/extensions/plugins/zz-example-hello/actions/start',
  );
  assert.equal(started.status, 200, started.payload);
  assert.equal(started.data.status, 'running');
}

async function checkUiAndApi(ctx: HostCtx): Promise<string> {
  const ui = await ctx.request('GET', '/plugin-ui/zz-example-hello/ui/index.html', {
    noCookie: true,
  });
  assert.equal(ui.statusCode, 200, ui.payload);
  assert.match(String(ui.headers['content-security-policy']), /sandbox allow-scripts/);
  const tokenRes = await readJson(
    ctx,
    'GET',
    '/api/v1/extensions/plugins/zz-example-hello/ui-token',
  );
  assert.equal(tokenRes.status, 200, tokenRes.payload);
  const token = String(tokenRes.data.token);
  const apiRes = await ctx.request('GET', '/plugin-api/zz-example-hello/hello?x=1', {
    noCookie: true,
    token,
  });
  assert.equal(apiRes.statusCode, 200, apiRes.payload);
  assert.deepEqual(JSON.parse(apiRes.payload), { ok: true, hasToken: true, path: '/hello' });
  assert.equal(apiRes.headers['cache-control'], 'no-store');
  return token;
}

async function assertLogsAndVersions(ctx: HostCtx, token: string): Promise<void> {
  const logs = await readJson(ctx, 'GET', '/api/v1/extensions/plugins/zz-example-hello/logs');
  const items = logs.data.items as Array<Record<string, string>>;
  const line = items.find((item) => item.message.includes('example token='));
  assert.equal(line?.message, 'example token=[REDACTED]');
  assert.equal(JSON.stringify(items).includes(EXAMPLE_TOKEN), false);
  const upgraded = await uploadUpgrade(ctx, 'zz-example-hello', zipOf('1.1.0'));
  assert.equal(upgraded.statusCode, 200, upgraded.payload);
  assert.equal(JSON.parse(upgraded.payload).data.version, '1.1.0');
  const rollback = await readJson(
    ctx,
    'POST',
    '/api/v1/extensions/plugins/zz-example-hello/rollback',
    {
      body: {},
    },
  );
  assert.equal(rollback.status, 200, rollback.payload);
  assert.equal(rollback.data.version, '1.0.0');
  assert.equal(rollback.data.previousVersion, '1.1.0');
  const removed = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-example-hello', {
    body: { confirmName: '示例小插件', deleteData: true },
  });
  assert.equal(removed.statusCode, 204, removed.payload);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins', 'zz-example-hello')), false);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-example-hello')), false);
  const oldToken = await ctx.request('GET', '/plugin-api/zz-example-hello/hello', {
    noCookie: true,
    token,
  });
  assert.equal(oldToken.statusCode, 404, oldToken.payload);
}

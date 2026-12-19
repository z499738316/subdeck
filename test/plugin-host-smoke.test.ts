import assert from 'node:assert/strict';
import test from 'node:test';
import {
  baseManifest,
  buildMultipart,
  createPluginHostContext,
  filesToZip,
  jsonOf,
  pluginFiles,
} from './helpers/plugin-host-fixtures.ts';

async function uploadInstall(ctx: Awaited<ReturnType<typeof createPluginHostContext>>) {
  const manifest = baseManifest({
    id: 'zz-smoke',
    name: '冒烟插件',
    ui: { entry: 'ui/index.html' },
    menu: { label: '冒烟' },
    configSchema: [{ key: 'apiKey', label: 'API Key', type: 'password', required: false }],
  });
  const zip = filesToZip(pluginFiles({ manifest, uiHtml: '<html><body>ok</body></html>' }));
  const previewForm = buildMultipart(
    { sourceKind: 'upload' },
    { name: 'package', filename: 'plugin.zip', data: zip },
  );
  const preview = await ctx.request('POST', '/api/v1/extensions/plugins/preview', {
    rawPayload: previewForm.payload,
    headers: { 'content-type': previewForm.contentType },
  });
  assert.equal(preview.statusCode, 200, preview.payload);
  const previewData = (jsonOf(preview).data as Record<string, unknown>) || {};
  assert.equal(previewData.action, 'install', preview.payload);
  const archiveSha = String(previewData.archiveSha256 || '');
  assert.match(archiveSha, /^[0-9a-f]{64}$/);
  const installForm = buildMultipart(
    { sourceKind: 'upload', expectedSha256: archiveSha, acknowledgeRisk: 'true' },
    { name: 'package', filename: 'plugin.zip', data: zip },
  );
  const installed = await ctx.request('POST', '/api/v1/extensions/plugins', {
    rawPayload: installForm.payload,
    headers: { 'content-type': installForm.contentType },
  });
  assert.equal(installed.statusCode, 201, installed.payload);
  return jsonOf(installed).data as Record<string, unknown>;
}

async function verifyRuntime(ctx: Awaited<ReturnType<typeof createPluginHostContext>>) {
  const list = await ctx.request('GET', '/api/v1/extensions/plugins');
  assert.equal(list.statusCode, 200, list.payload);
  assert.equal((jsonOf(list).data as { stats: { running: number } }).stats.running, 1);
  const ui = await ctx.request('GET', '/plugin-ui/zz-smoke/ui/index.html', { noCookie: true });
  assert.equal(ui.statusCode, 200, ui.payload);
  assert.match(String(ui.headers['content-security-policy'] || ''), /sandbox allow-scripts/);
  const tokenRes = await ctx.request('GET', '/api/v1/extensions/plugins/zz-smoke/ui-token');
  assert.equal(tokenRes.statusCode, 200, tokenRes.payload);
  const token = (jsonOf(tokenRes).data as { token: string }).token;
  const api = await ctx.request('POST', '/plugin-api/zz-smoke/ping', {
    noCookie: true,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    rawPayload: JSON.stringify({ hello: 'world' }),
  });
  assert.equal(api.statusCode, 200, api.payload);
  assert.equal((api.json() as { ok: boolean }).ok, true);
}

test('L2 冒烟：上传预览/安装/启动/页面 token/API/日志/停止/卸载', async (t) => {
  const ctx = await createPluginHostContext(t);
  const detail = await uploadInstall(ctx);
  assert.equal(detail.id, 'zz-smoke');
  assert.equal(detail.status, 'running', JSON.stringify(detail));
  await verifyRuntime(ctx);
  const logs = await ctx.request('GET', '/api/v1/extensions/plugins/zz-smoke/logs');
  assert.equal(logs.statusCode, 200, logs.payload);
  assert.ok((jsonOf(logs).data as { items: unknown[] }).items.length >= 1);
  const stopped = await ctx.request('POST', '/api/v1/extensions/plugins/zz-smoke/actions/stop', {
    body: {},
  });
  assert.equal(stopped.statusCode, 200, stopped.payload);
  assert.equal((jsonOf(stopped).data as { status: string }).status, 'stopped');
  const removed = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-smoke', {
    body: { confirmName: '冒烟插件', deleteData: true },
  });
  assert.equal(removed.statusCode, 204, removed.payload);
});

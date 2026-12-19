import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  pluginFiles,
  uploadUpgrade,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

const PID_ENTRY = `
import fs from 'node:fs'; import path from 'node:path';

export async function activate() {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'pid.txt'), String(process.pid));
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'data.txt'), 'keep-me');
}
export async function deactivate() {}
`;

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

function errorOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { error: JsonRecord }).error;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitPidGone(pid: number): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (!pidAlive(pid)) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('plugin process still alive');
}

test('卸载：名称不匹配 422 不执行；正确名称默认保留数据；删除数据需显式勾选并写审计', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-un', name: '卸载测试插件' });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: PID_ENTRY })))).statusCode,
    201,
  );
  await ctx.waitFor(() =>
    fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-un', 'pid.txt')),
  );
  const pid = Number(
    fs.readFileSync(path.join(ctx.dataDir, 'plugins-data', 'zz-un', 'pid.txt'), 'utf8'),
  );
  assert.equal(pidAlive(pid), true);
  const cfg = await ctx.request('PUT', '/api/v1/extensions/plugins/zz-un/config', {
    body: { values: {} },
  });
  assert.equal(cfg.statusCode, 200, cfg.payload);
  const wrong = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-un', {
    body: { confirmName: '错误名称' },
  });
  assert.equal(wrong.statusCode, 422, wrong.payload);
  assert.equal(errorOf(wrong).fieldErrors[0].path, 'body.confirmName');
  const missing = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-un', { body: {} });
  assert.equal(missing.statusCode, 422, missing.payload);
  assert.equal(dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-un')).id, 'zz-un');
  const ok = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-un', {
    body: { confirmName: '卸载测试插件' },
  });
  assert.equal(ok.statusCode, 204, ok.payload);
  assert.equal(ok.payload, '');
  await waitPidGone(pid);
  const gone = await ctx.request('GET', '/api/v1/extensions/plugins/zz-un');
  assert.equal(gone.statusCode, 404, gone.payload);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins', 'zz-un')), false);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugin-snapshots', 'zz-un')), false);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-un', 'data.txt')), true);
  const cfgRows = ctx.db
    .prepare('SELECT 1 FROM host_plugin_configs WHERE plugin_id = ?')
    .get('zz-un');
  assert.equal(cfgRows, undefined);
  const audits = ctx.audit('plugin_host.uninstall');
  assert.equal(audits.length, 1);
  const detail = audits[0].detail as JsonRecord;
  assert.equal(detail.deleteData, false);
  assert.equal(detail.result, 'ok');
  assert.equal(detail.version, '1.0.0');
  assert.equal(ctx.audit('plugin_host.data_delete').length, 0);
});

test('卸载删除数据：删除 plugins-data 与快照，写 data_delete 审计；未知 id 404；快照随升级产生', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-un-del', name: '删除数据插件' });
  assert.equal(
    (await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry: PID_ENTRY })))).statusCode,
    201,
  );
  await ctx.waitFor(() =>
    fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-un-del', 'pid.txt')),
  );
  const upgraded = manifest;
  const v11 = baseManifest({ id: 'zz-un-del', name: '删除数据插件', version: '1.1.0' });
  assert.equal(
    (
      await uploadUpgrade(
        ctx,
        'zz-un-del',
        filesToZip(pluginFiles({ manifest: v11, entry: PID_ENTRY })),
      )
    ).statusCode,
    200,
  );
  const snaps = path.join(ctx.dataDir, 'plugin-snapshots', 'zz-un-del');
  assert.equal(fs.existsSync(snaps), true);
  const pidFile = path.join(ctx.dataDir, 'plugins-data', 'zz-un-del', 'pid.txt');
  await ctx.waitFor(() => fs.existsSync(pidFile));
  const currentPid = Number(fs.readFileSync(pidFile, 'utf8'));
  const ok = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-un-del', {
    body: { confirmName: '删除数据插件', deleteData: true },
  });
  assert.equal(ok.statusCode, 204, ok.payload);
  await waitPidGone(currentPid);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins-data', 'zz-un-del')), false);
  assert.equal(fs.existsSync(snaps), false);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins', 'zz-un-del')), false);
  const audit = ctx.audit('plugin_host.uninstall')[0].detail as JsonRecord;
  assert.equal(audit.deleteData, true);
  const dataDelete = ctx.audit('plugin_host.data_delete');
  assert.equal(dataDelete.length, 1);
  assert.equal((dataDelete[0].detail as JsonRecord).pluginId, 'zz-un-del');
  assert.equal((dataDelete[0].detail as JsonRecord).result, 'ok');
  const unknown = await ctx.request('DELETE', '/api/v1/extensions/plugins/zz-nope', {
    body: { confirmName: 'x' },
  });
  assert.equal(unknown.statusCode, 404, unknown.payload);
  void upgraded;
});

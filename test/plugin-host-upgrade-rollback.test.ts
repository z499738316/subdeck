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
  type HostCtx,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

function entryFor(version: string, extra = ''): string {
  return `
import fs from 'node:fs'; import path from 'node:path';

export async function activate() {
  fs.appendFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'history.txt'), '${version}\\n');
}
export async function deactivate() {}
${extra}
`;
}

const V2_MIGRATE = `
export async function migrate(host, meta) {
  const dir = process.env.PLUGIN_DATA_DIR;
  fs.writeFileSync(path.join(dir, 'migrated.json'), JSON.stringify(meta));
  fs.writeFileSync(path.join(dir, 'v2-only.txt'), 'v2');
}
`;

const V3_FAIL_MIGRATE = `
export async function migrate(host, meta) {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'v3-write.txt'), JSON.stringify(meta));
  throw new Error('migration boom');
}
`;

function manifestFor(
  id: string,
  version: string,
  dataVersion: number,
  extra: Record<string, unknown> = {},
) {
  return baseManifest({ id, version, dataVersion, ...extra });
}

function zipFor(manifest: Record<string, unknown>, entry: string) {
  return filesToZip(pluginFiles({ manifest, entry }));
}

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

function errorOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { error: JsonRecord }).error;
}

function dataPath(ctx: HostCtx, id: string, file: string) {
  return path.join(ctx.dataDir, 'plugins-data', id, file);
}

function historyOf(ctx: HostCtx, id: string): string[] {
  const file = dataPath(ctx, id, 'history.txt');
  return fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)
    : [];
}

function versionsOnDisk(ctx: HostCtx, id: string): string[] {
  return fs.readdirSync(path.join(ctx.dataDir, 'plugins', id, 'versions')).sort();
}

function snapshotsOnDisk(ctx: HostCtx, id: string): string[] {
  const root = path.join(ctx.dataDir, 'plugin-snapshots', id);
  return fs.existsSync(root) ? fs.readdirSync(root).sort() : [];
}

test('同 dataVersion 回滚：仅上一版本、恢复运行与元数据；版本目录缺失返回 version_missing', async (t) => {
  const ctx = await createPluginHostContext(t);
  const v1 = manifestFor('zz-rb', '1.0.0', 1);
  assert.equal((await installUpload(ctx, zipFor(v1, entryFor('1.0.0')))).statusCode, 201);
  await ctx.waitFor(() => historyOf(ctx, 'zz-rb').length === 1);
  const none = await ctx.request('POST', '/api/v1/extensions/plugins/zz-rb/rollback', { body: {} });
  assert.equal(none.statusCode, 404, none.payload);
  assert.equal(errorOf(none).code, 'not_found');
  const v2 = manifestFor('zz-rb', '1.1.0', 1);
  assert.equal((await uploadUpgrade(ctx, 'zz-rb', zipFor(v2, entryFor('1.1.0')))).statusCode, 200);
  const rb = await ctx.request('POST', '/api/v1/extensions/plugins/zz-rb/rollback', { body: {} });
  assert.equal(rb.statusCode, 200, rb.payload);
  const detail = dataOf(rb);
  assert.equal(detail.version, '1.0.0');
  assert.equal(detail.previousVersion, '1.1.0');
  assert.equal(detail.status, 'running');
  assert.equal(historyOf(ctx, 'zz-rb').join(','), '1.0.0,1.1.0,1.0.0');
  assert.deepEqual(versionsOnDisk(ctx, 'zz-rb'), ['1.0.0', '1.1.0']);
  const audits = ctx.audit('plugin_host.rollback');
  assert.equal(audits.length, 1);
  const a = audits[0].detail as JsonRecord;
  assert.equal(a.result, 'ok');
  assert.equal(a.toVersion, '1.0.0');
  assert.equal(a.fromVersion, '1.1.0');
  const again = await ctx.request('POST', '/api/v1/extensions/plugins/zz-rb/rollback', {
    body: {},
  });
  assert.equal(again.statusCode, 200, again.payload);
  assert.equal(dataOf(again).version, '1.1.0');
  fs.rmSync(path.join(ctx.dataDir, 'plugins', 'zz-rb', 'versions', '1.0.0'), {
    recursive: true,
    force: true,
  });
  const missing = await ctx.request('POST', '/api/v1/extensions/plugins/zz-rb/rollback', {
    body: {},
  });
  assert.equal(missing.statusCode, 409, missing.payload);
  assert.equal(errorOf(missing).code, 'version_missing');
  assert.equal(
    dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-rb')).version,
    '1.1.0',
  );
});

test('dataVersion 提升：强制快照、migrate 调用、快照目录内容；降低回滚需确认并恢复旧数据', async (t) => {
  const ctx = await createPluginHostContext(t);
  const v1 = manifestFor('zz-mig', '1.0.0', 1);
  assert.equal((await installUpload(ctx, zipFor(v1, entryFor('1.0.0')))).statusCode, 201);
  fs.writeFileSync(dataPath(ctx, 'zz-mig', 'data-v1.txt'), 'one');
  await ctx.waitFor(() => historyOf(ctx, 'zz-mig').length === 1);
  const v2 = manifestFor('zz-mig', '2.0.0', 2);
  const upgraded = await uploadUpgrade(
    ctx,
    'zz-mig',
    zipFor(v2, entryFor('2', V2_MIGRATE)),
    'upgrade.zip',
    {
      preUpgradeBackup: 'false',
    },
  );
  assert.equal(upgraded.statusCode, 200, upgraded.payload);
  const detail = dataOf(upgraded);
  assert.equal(detail.version, '2.0.0');
  assert.equal(detail.dataVersion, 2);
  assert.equal(detail.status, 'running');
  assert.deepEqual(JSON.parse(fs.readFileSync(dataPath(ctx, 'zz-mig', 'migrated.json'), 'utf8')), {
    from: 1,
    to: 2,
  });
  assert.equal(fs.existsSync(dataPath(ctx, 'zz-mig', 'v2-only.txt')), true);
  assert.equal(historyOf(ctx, 'zz-mig').join(','), '1.0.0,2');
  const snaps = snapshotsOnDisk(ctx, 'zz-mig');
  assert.equal(snaps.length, 1, 'dataVersion 提升即使 preUpgradeBackup=false 也强制快照');
  assert.equal(
    fs.existsSync(path.join(ctx.dataDir, 'plugin-snapshots', 'zz-mig', snaps[0], 'data-v1.txt')),
    true,
  );
  const denied = await ctx.request('POST', '/api/v1/extensions/plugins/zz-mig/rollback', {
    body: {},
  });
  assert.equal(denied.statusCode, 409, denied.payload);
  const derr = errorOf(denied);
  assert.equal(derr.code, 'data_loss_confirmation');
  assert.equal(derr.details.requiresDataLossConfirm, true);
  assert.equal(derr.details.previousVersion, '1.0.0');
  assert.equal(derr.details.currentVersion, '2.0.0');
  assert.equal(fs.existsSync(dataPath(ctx, 'zz-mig', 'v2-only.txt')), true);
  const allowed = await ctx.request('POST', '/api/v1/extensions/plugins/zz-mig/rollback', {
    body: { acknowledgeDataLoss: true },
  });
  assert.equal(allowed.statusCode, 200, allowed.payload);
  const back = dataOf(allowed);
  assert.equal(back.version, '1.0.0');
  assert.equal(back.dataVersion, 1);
  assert.equal(back.status, 'running');
  assert.equal(fs.existsSync(dataPath(ctx, 'zz-mig', 'v2-only.txt')), false);
  assert.equal(fs.existsSync(dataPath(ctx, 'zz-mig', 'migrated.json')), false);
  assert.equal(fs.readFileSync(dataPath(ctx, 'zz-mig', 'data-v1.txt'), 'utf8'), 'one');
  assert.equal(historyOf(ctx, 'zz-mig').join(','), '1.0.0,1.0.0');
});

test('迁移失败/缺少 migrate/降低 dataVersion：升级拒绝并自动回滚旧版本与数据', async (t) => {
  const ctx = await createPluginHostContext(t);
  const v1 = manifestFor('zz-mfail', '1.0.0', 1);
  assert.equal((await installUpload(ctx, zipFor(v1, entryFor('1.0.0')))).statusCode, 201);
  await ctx.waitFor(() => historyOf(ctx, 'zz-mfail').length === 1);
  const v3 = manifestFor('zz-mfail', '3.0.0', 3);
  const res = await uploadUpgrade(ctx, 'zz-mfail', zipFor(v3, entryFor('3', V3_FAIL_MIGRATE)));
  assert.equal(res.statusCode, 500, res.payload);
  const err = errorOf(res);
  assert.equal(err.code, 'data_migration_failed');
  assert.equal(err.details.rolledBack, true);
  assert.equal(err.details.previousVersion, '1.0.0');
  assert.equal(err.details.toVersion, '3.0.0');
  const detail = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-mfail'));
  assert.equal(detail.version, '1.0.0');
  assert.equal(detail.dataVersion, 1);
  assert.equal(detail.status, 'running');
  assert.deepEqual(versionsOnDisk(ctx, 'zz-mfail'), ['1.0.0']);
  assert.equal(fs.existsSync(dataPath(ctx, 'zz-mfail', 'v3-write.txt')), false);
  const v2NoMigrate = manifestFor('zz-mfail', '2.0.0', 2);
  const missing = await uploadUpgrade(ctx, 'zz-mfail', zipFor(v2NoMigrate, entryFor('2')));
  assert.equal(missing.statusCode, 500, missing.payload);
  assert.equal(errorOf(missing).code, 'data_migration_failed');
  assert.equal(errorOf(missing).details.rolledBack, true);
  assert.equal(
    dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-mfail')).version,
    '1.0.0',
  );
  const v2 = manifestFor('zz-mfail', '2.0.0', 2);
  assert.equal(
    (await uploadUpgrade(ctx, 'zz-mfail', zipFor(v2, entryFor('2', V2_MIGRATE)))).statusCode,
    200,
  );
  const lower = manifestFor('zz-mfail', '2.1.0', 1);
  const downgrade = await uploadUpgrade(ctx, 'zz-mfail', zipFor(lower, entryFor('2.1')));
  assert.equal(downgrade.statusCode, 422, downgrade.payload);
  assert.equal(errorOf(downgrade).code, 'invalid_package');
  assert.equal(
    dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-mfail')).version,
    '2.0.0',
  );
  const audits = ctx.audit('plugin_host.upgrade').filter((row) => {
    const d = row.detail as JsonRecord;
    return d.result === 'failed' && d.toVersion === '3.0.0';
  });
  assert.equal(audits.length, 1);
  assert.equal((audits[0].detail as JsonRecord).rolledBack, true);
  assert.equal((audits[0].detail as JsonRecord).errorCategory, 'data_migration_failed');
});

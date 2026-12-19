import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  baseManifest,
  buildMultipart,
  createPluginHostContext,
  filesToZip,
  installUpload,
  jsonOf,
  pluginFiles,
  previewUpload,
  uploadUpgrade,
  type HostCtx,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

function entryFor(version: string): string {
  return `
import fs from 'node:fs'; import path from 'node:path';
export async function activate() {
  fs.appendFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'history.txt'), '${version}\\n');
}
export async function deactivate() {}
`;
}

const BAD_ENTRY = `
import fs from 'node:fs'; import path from 'node:path';

export async function activate() {
  fs.appendFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'history.txt'), 'bad\\n');
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'bad-marker.txt'), 'x');
  throw new Error('boom');
}
export async function deactivate() {}
`;

function manifestFor(id: string, version: string, extra: Record<string, unknown> = {}) {
  return baseManifest({ id, version, ...extra });
}

function zipFor(manifest: Record<string, unknown>, entry = entryFor(String(manifest.version))) {
  return filesToZip(pluginFiles({ manifest, entry }));
}

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

function errorOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { error: JsonRecord }).error;
}

function historyOf(ctx: HostCtx, id: string): string[] {
  const file = path.join(ctx.dataDir, 'plugins-data', id, 'history.txt');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean);
}

function versionsOnDisk(ctx: HostCtx, id: string): string[] {
  return fs.readdirSync(path.join(ctx.dataDir, 'plugins', id, 'versions')).sort();
}

function snapshotsOnDisk(ctx: HostCtx, id: string): string[] {
  const root = path.join(ctx.dataDir, 'plugin-snapshots', id);
  return fs.existsSync(root) ? fs.readdirSync(root).sort() : [];
}

async function rawUpgrade(ctx: HostCtx, id: string, bytes: Buffer, fields: Record<string, string>) {
  const preview = await previewUpload(ctx, bytes);
  assert.equal(preview.statusCode, 200, preview.payload);
  const sha = String((jsonOf(preview).data as JsonRecord).archiveSha256);
  const form = buildMultipart(
    { sourceKind: 'upload', expectedSha256: sha, ...fields },
    { name: 'package', filename: 'upgrade.zip', data: bytes },
  );
  return ctx.request('POST', `/api/v1/extensions/plugins/${id}/upgrade`, {
    rawPayload: form.payload,
    headers: { 'content-type': form.contentType },
  });
}

test('上传来源升级：风险确认/预期值/版本与 id 校验失败不改变现有插件', async (t) => {
  const ctx = await createPluginHostContext(t);
  const m1 = manifestFor('zz-up', '1.0.0');
  assert.equal((await installUpload(ctx, zipFor(m1))).statusCode, 201);
  await ctx.waitFor(() => historyOf(ctx, 'zz-up').length === 1);
  const v11 = manifestFor('zz-up', '1.1.0');
  const noAck = await rawUpgrade(ctx, 'zz-up', zipFor(v11), {});
  assert.equal(noAck.statusCode, 422, noAck.payload);
  const wrongShaForm = buildMultipart(
    { sourceKind: 'upload', expectedSha256: 'f'.repeat(64), acknowledgeRisk: 'true' },
    { name: 'package', filename: 'u.zip', data: zipFor(v11) },
  );
  const wrong = await ctx.request('POST', '/api/v1/extensions/plugins/zz-up/upgrade', {
    rawPayload: wrongShaForm.payload,
    headers: { 'content-type': wrongShaForm.contentType },
  });
  assert.equal(wrong.statusCode, 422, wrong.payload);
  assert.equal(errorOf(wrong).code, 'invalid_package');
  const same = await uploadUpgrade(ctx, 'zz-up', zipFor(m1));
  assert.equal(same.statusCode, 422, same.payload);
  assert.equal(errorOf(same).code, 'version_not_higher');
  const other = await uploadUpgrade(ctx, 'zz-up', zipFor(manifestFor('zz-other', '2.0.0')));
  assert.equal(other.statusCode, 422, other.payload);
  assert.equal(errorOf(other).code, 'invalid_package');
  let detail = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-up'));
  assert.equal(detail.version, '1.0.0');
  assert.equal(detail.status, 'running');
  const upgraded = await uploadUpgrade(ctx, 'zz-up', zipFor(v11));
  assert.equal(upgraded.statusCode, 200, upgraded.payload);
  detail = dataOf(upgraded);
  assert.equal(detail.version, '1.1.0');
  assert.equal(detail.previousVersion, '1.0.0');
  assert.equal(detail.version, '1.1.0');
  assert.equal(detail.status, 'running');
  assert.equal(historyOf(ctx, 'zz-up').join(','), '1.0.0,1.1.0');
  assert.deepEqual(versionsOnDisk(ctx, 'zz-up'), ['1.0.0', '1.1.0']);
  const upgradeAudit = ctx.audit('plugin_host.upgrade');
  assert.ok(upgradeAudit.some((row) => (row.detail as JsonRecord).result === 'ok'));
  assert.ok(upgradeAudit.some((row) => (row.detail as JsonRecord).result === 'failed'));
  const confirmed = ctx.audit('plugin_host.permission_confirm');
  assert.equal(confirmed.length, 0);
});

test('升级新增权限：未确认返回 409 confirmation_required，确认后写 permission_confirm 并保留最近 2 版', async (t) => {
  const ctx = await createPluginHostContext(t);
  const m1 = manifestFor('zz-perm', '1.0.0');
  assert.equal((await installUpload(ctx, zipFor(m1))).statusCode, 201);
  const v2 = manifestFor('zz-perm', '1.1.0', {
    permissions: { network: ['api.example.com'], hostApi: ['log.write', 'storage.kv'] },
  });
  const unconfirmed = await uploadUpgrade(ctx, 'zz-perm', zipFor(v2));
  assert.equal(unconfirmed.statusCode, 409, unconfirmed.payload);
  const err = errorOf(unconfirmed);
  assert.equal(err.code, 'confirmation_required');
  assert.equal(err.details.requiresPermissionConfirm, true);
  assert.equal(err.details.fromVersion, '1.0.0');
  assert.equal(err.details.toVersion, '1.1.0');
  assert.equal(ctx.audit('plugin_host.permission_confirm').length, 0);
  let detail = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-perm'));
  assert.equal(detail.version, '1.0.0');
  assert.equal(detail.status, 'running');
  const confirmed = await uploadUpgrade(ctx, 'zz-perm', zipFor(v2), 'upgrade.zip', {
    acknowledgePermissions: 'true',
  });
  assert.equal(confirmed.statusCode, 200, confirmed.payload);
  detail = dataOf(confirmed);
  assert.equal(detail.version, '1.1.0');
  assert.equal(detail.previousVersion, '1.0.0');
  assert.equal(detail.permissionsFull.network[0], 'api.example.com');
  const permits = ctx.audit('plugin_host.permission_confirm');
  assert.equal(permits.length, 1);
  assert.equal((permits[0].detail as JsonRecord).fromVersion, '1.0.0');
  assert.equal((permits[0].detail as JsonRecord).permissionCount, 3);
  const v3 = manifestFor('zz-perm', '1.2.0', {
    permissions: { network: ['api.example.com'], hostApi: ['log.write', 'storage.kv'] },
  });
  const third = await uploadUpgrade(ctx, 'zz-perm', zipFor(v3), 'upgrade.zip', {
    acknowledgePermissions: 'true',
  });
  assert.equal(third.statusCode, 200, third.payload);
  assert.deepEqual(versionsOnDisk(ctx, 'zz-perm'), ['1.1.0', '1.2.0']);
  const rows = ctx.db
    .prepare('SELECT version FROM host_plugin_versions WHERE plugin_id = ? ORDER BY version')
    .all('zz-perm') as Array<{ version: string }>;
  assert.deepEqual(
    rows.map((row) => row.version),
    ['1.1.0', '1.2.0'],
  );
  assert.equal(snapshotsOnDisk(ctx, 'zz-perm').length, 2);
  const ok = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-perm'));
  assert.equal(ok.previousVersion, '1.1.0');
});

test('升级目标版本启动失败：自动回滚旧版本/数据快照/元数据并返回 rolledBack 详情', async (t) => {
  const ctx = await createPluginHostContext(t);
  const m1 = manifestFor('zz-fail', '1.0.0');
  assert.equal((await installUpload(ctx, zipFor(m1))).statusCode, 201);
  await ctx.waitFor(() => historyOf(ctx, 'zz-fail').length === 1);
  const bad = manifestFor('zz-fail', '1.1.0');
  const res = await uploadUpgrade(ctx, 'zz-fail', zipFor(bad, BAD_ENTRY));
  assert.equal(res.statusCode, 500, res.payload);
  const err = errorOf(res);
  assert.equal(err.code, 'crash');
  assert.equal(err.details.rolledBack, true);
  assert.equal(err.details.previousVersion, '1.0.0');
  assert.equal(err.details.fromVersion, '1.0.0');
  assert.equal(err.details.toVersion, '1.1.0');
  const detail = dataOf(await ctx.request('GET', '/api/v1/extensions/plugins/zz-fail'));
  assert.equal(detail.version, '1.0.0');
  assert.equal(detail.status, 'running');
  assert.equal(detail.previousVersion, null);
  assert.deepEqual(versionsOnDisk(ctx, 'zz-fail'), ['1.0.0']);
  const dataDir = path.join(ctx.dataDir, 'plugins-data', 'zz-fail');
  assert.equal(fs.existsSync(path.join(dataDir, 'bad-marker.txt')), false);
  assert.equal(historyOf(ctx, 'zz-fail').join(','), '1.0.0,1.0.0');
  const audit = ctx.audit('plugin_host.upgrade').filter((row) => {
    const d = row.detail as JsonRecord;
    return d.result === 'failed' && d.toVersion === '1.1.0';
  });
  assert.equal(audit.length, 1);
  assert.equal((audit[0].detail as JsonRecord).rolledBack, true);
  assert.equal((audit[0].detail as JsonRecord).errorCategory, 'crash');
});

test('升级新增 subscriptions.content.write：未确认 409，确认后权限生效并写 permission_confirm', async (t) => {
  const ctx = await createPluginHostContext(t);
  const m1 = manifestFor('zz-up-content', '1.0.0', {
    permissions: {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['subscriptions.read', 'subscriptions.write'],
    },
  });
  assert.equal((await installUpload(ctx, zipFor(m1))).statusCode, 201);
  const m2 = manifestFor('zz-up-content', '1.1.0', {
    permissions: {
      network: [],
      allowPrivateNetwork: false,
      hostApi: ['subscriptions.read', 'subscriptions.write', 'subscriptions.content.write'],
    },
  });
  const denied = await uploadUpgrade(ctx, 'zz-up-content', zipFor(m2));
  assert.equal(denied.statusCode, 409, denied.payload);
  assert.equal(errorOf(denied).code, 'confirmation_required');
  assert.equal(errorOf(denied).details?.requiresPermissionConfirm, true);
  assert.equal(ctx.audit('plugin_host.permission_confirm').length, 0);
  const allowed = await uploadUpgrade(ctx, 'zz-up-content', zipFor(m2), 'upgrade.zip', {
    acknowledgePermissions: 'true',
  });
  assert.equal(allowed.statusCode, 200, allowed.payload);
  const detail = dataOf(allowed);
  assert.equal(detail.version, '1.1.0');
  assert.ok(detail.permissionsFull.hostApi.includes('subscriptions.content.write'));
  assert.equal(ctx.audit('plugin_host.permission_confirm').length, 1);
});

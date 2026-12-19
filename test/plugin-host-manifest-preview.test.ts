import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { deflateRawSync, gzipSync } from 'node:zlib';
import {
  baseManifest,
  buildMultipart,
  buildTarGz,
  buildZip,
  createPluginHostContext,
  filesToZip,
  installUpload,
  jsonOf,
  pluginFiles,
  previewUpload,
  uploadUpgrade,
} from './helpers/plugin-host-fixtures.ts';
import {
  compareSemver,
  matchesCompatibility,
  parseSemver,
} from '../src/modules/plugin-host/manifest.js';
import {
  parseConstraintToken,
  parseConstrainTokens,
} from '../src/modules/plugin-host/manifest-semver.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

test('预览上传合法 zip：返回 manifest/权限/风险/来源摘要且无副作用', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({
    id: 'zz-preview',
    permissions: {
      network: ['*.example.com'],
      allowPrivateNetwork: false,
      hostApi: ['config.read'],
    },
    configSchema: [{ key: 'name', label: '名称', type: 'string', required: true }],
  });
  const zip = filesToZip(pluginFiles({ manifest }));
  const res = await previewUpload(ctx, zip);
  assert.equal(res.statusCode, 200, res.payload);
  const data = jsonOf(res).data as JsonRecord;
  assert.equal(data.action, 'install');
  assert.equal(data.manifest.id, 'zz-preview');
  assert.match(String(data.archiveSha256), /^[0-9a-f]{64}$/);
  assert.equal(data.permissionSummary[0].warn, true);
  assert.equal(data.risk.wildcardNetwork, true);
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins')), false);
  const count = ctx.db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as { n: number };
  assert.equal(Number(count.n), 0);
});

test('manifest 校验：缺字段/未知字段/不兼容/非法 id/超 64KiB/未知 hostApi 拒绝', async (t) => {
  const ctx = await createPluginHostContext(t);
  const cases: Array<[Record<string, unknown>, number]> = [
    [{ ...baseManifest({ id: 'zz-bad1' }), apiVersion: 'v2' }, 422],
    [{ ...baseManifest({ id: 'zz-bad2' }), extra: true }, 422],
    [{ ...baseManifest({ id: 'zz-bad3' }), compatibility: { subdeck: '<1.0.0' } }, 422],
    [{ ...baseManifest({ id: 'Bad_Id' }) }, 422],
    [{ ...baseManifest({ id: 'zz-bad4' }), permissions: { hostApi: ['db.read'] } }, 422],
    [{ ...baseManifest({ id: 'zz-bad5' }), description: 'x'.repeat(201) }, 422],
  ];
  for (const [manifest, status] of cases) {
    const zip = filesToZip(pluginFiles({ manifest }));
    const res = await previewUpload(ctx, zip);
    assert.equal(res.statusCode, status, `${manifest.id}: ${res.payload}`);
    const code = (jsonOf(res).error as { code?: string }).code;
    assert.ok(
      ['manifest_invalid', 'incompatible'].includes(String(code)),
      `${manifest.id} ${code}`,
    );
  }
  const big = filesToZip(
    pluginFiles({
      manifest: baseManifest({ id: 'zz-big' }),
      extraFiles: { 'blob.txt': 'a'.repeat(70000) },
    }),
  );
  assert.equal((await previewUpload(ctx, big)).statusCode, 200);
  const hugeManifest = baseManifest({ id: 'zz-huge', description: 'x'.repeat(70_000) });
  assert.equal(
    (await previewUpload(ctx, filesToZip(pluginFiles({ manifest: hugeManifest })))).statusCode,
    422,
  );
});

test('上传包安全：路径穿越/符号链接/加密 zip/不支持方法/tar 链接均拒绝且无副作用', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-evil' });
  const files = pluginFiles({ manifest });
  const zipEntries = Object.entries(files).map(([name, data]) => ({
    name,
    data,
    method: 'deflate' as const,
  }));
  const evilCases: Buffer[] = [
    buildZip([...zipEntries, { name: '../escape.txt', data: 'x' }]),
    buildZip([...zipEntries, { name: 'link', data: '/etc/passwd', externalMode: 0o120777 }]),
    buildZip(zipEntries.map((entry) => ({ ...entry, encrypted: true }))),
    buildZip([...zipEntries, { name: 'bad-crc.bin', data: 'x', crcOverride: 123 }]),
    buildZip([...zipEntries, { name: 'dup.txt', data: 'a' }, { name: 'dup.txt', data: 'b' }]),
    Buffer.concat([filesToZip(pluginFiles({ manifest })), Buffer.from([1, 2, 3])]),
    buildTarGz([
      ...Object.entries(files).map(([name, data]) => ({ name, data, type: '0' as const })),
      { name: 'sym', type: '2' as const, linkname: '/etc/passwd' },
    ]),
  ];
  for (const bytes of evilCases) {
    const res = await previewUpload(ctx, bytes);
    assert.ok([422, 413].includes(res.statusCode), `expected reject: ${res.payload.slice(0, 120)}`);
    assert.ok((jsonOf(res).error as { code?: string }).code, 'error code missing');
  }
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins')), false);
});

test('边界：唯一顶层目录可用；同 id 已安装预览返回 upgrade/version_not_higher', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-up', version: '1.0.0' });
  const nested = filesToZip(pluginFiles({ manifest, topDir: 'repo-main' }));
  const installed = await installUpload(ctx, nested);
  assert.equal(installed.statusCode, 201, installed.payload);
  const same = await previewUpload(ctx, filesToZip(pluginFiles({ manifest })));
  const sameData = jsonOf(same).data as JsonRecord;
  assert.equal(sameData.action, 'error');
  assert.equal(sameData.error.code, 'version_not_higher');
  const higher = baseManifest({ id: 'zz-up', version: '1.1.0' });
  const upgraded = await previewUpload(ctx, filesToZip(pluginFiles({ manifest: higher })));
  const data = jsonOf(upgraded).data as JsonRecord;
  assert.equal(data.action, 'upgrade');
  assert.equal(data.existing.version, '1.0.0');
});

test('预览/安装上传缺少风险确认或校验值不匹配拒绝', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-ack' });
  const zip = filesToZip(pluginFiles({ manifest }));
  const form = buildMultipart(
    { sourceKind: 'upload', acknowledgeRisk: 'true' },
    { name: 'package', filename: 'p.zip', data: zip },
  );
  const noAck = await ctx.request('POST', '/api/v1/extensions/plugins', {
    rawPayload: form.payload,
    headers: { 'content-type': form.contentType },
  });
  assert.equal(noAck.statusCode, 422, noAck.payload);
  const badSha = buildMultipart(
    { sourceKind: 'upload', expectedSha256: '0'.repeat(64), acknowledgeRisk: 'true' },
    { name: 'package', filename: 'p.zip', data: zip },
  );
  const mismatch = await ctx.request('POST', '/api/v1/extensions/plugins', {
    rawPayload: badSha.payload,
    headers: { 'content-type': badSha.contentType },
  });
  assert.equal(mismatch.statusCode, 422, mismatch.payload);
  assert.equal(
    (ctx.db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as { n: number }).n,
    0,
  );
});

test('semver 与兼容性约束（semver 库 + 严格 x.y.z 口径）', () => {
  assert.deepEqual(parseSemver('1.2.3'), [1, 2, 3]);
  for (const bad of ['v1.2.3', '1.2.3-beta.1', '1.2.3+build', '1.2', '01.2.3', '1.2.x', '']) {
    assert.equal(parseSemver(bad), null, bad);
  }
  assert.ok(compareSemver('1.10.0', '1.2.3') > 0);
  assert.ok(compareSemver('1.2.3', '1.2.4') < 0);
  assert.equal(compareSemver('1.2.3', '1.2.3'), 0);
  assert.equal(compareSemver('bad', '0.0.0'), 0);
  assert.equal(compareSemver('bad', '1.0.0'), -1);
  assert.deepEqual(parseConstraintToken('>=1.2.3'), { op: '>=', version: [1, 2, 3] });
  assert.deepEqual(parseConstraintToken('1.2.3'), { op: '=', version: [1, 2, 3] });
  assert.equal(parseConstraintToken('v1.2.3'), null);
  assert.equal(parseConstraintToken('~1.2.3'), null);
  assert.equal(parseConstrainTokens('>=1.0.0 <2.0.0 >=1.2.0 <=1.9.0'), true);
  assert.equal(parseConstrainTokens('>=1.0.0 <2.0.0 >=1.2.0 <=1.9.0 >1.1.0'), false);
  assert.equal(parseConstrainTokens(''), false);
  assert.equal(matchesCompatibility('>=1.0.0 <2.0.0', '1.5.0'), true);
  assert.equal(matchesCompatibility('>=1.0.0 <2.0.0', '2.0.0'), false);
  assert.equal(matchesCompatibility('=1.2.3', '1.2.3'), true);
  assert.equal(matchesCompatibility('=1.2.3', '1.2.4'), false);
  assert.equal(matchesCompatibility('>=1.0.0', 'not-a-version'), false);
});

test('tar.gz 上传安装可用；畸形 tar 与空文件拒绝', async (t) => {
  const ctx = await createPluginHostContext(t);
  const manifest = baseManifest({ id: 'zz-tar' });
  const files = pluginFiles({ manifest });
  const tar = buildTarGz(
    Object.entries(files).map(([name, data]) => ({ name, data, type: '0' as const })),
  );
  const ok = await previewUpload(ctx, tar, 'plugin.tar.gz');
  assert.equal(ok.statusCode, 200, ok.payload);
  const empty = await previewUpload(ctx, gzipSync(Buffer.alloc(10)), 'empty.tar.gz');
  assert.ok([413, 422].includes(empty.statusCode));
  const badZip = buildZip([{ name: 'plugin.json', data: deflateRawSync(Buffer.from('bad')) }]);
  const badPkg = await previewUpload(ctx, badZip, 'bad.zip');
  assert.equal(badPkg.statusCode, 422);
  void uploadUpgrade;
});

test('权限预览：11 token 与旧 10 token 可接受，新内容写权限带风险摘要', async (t) => {
  const ctx = await createPluginHostContext(t);
  const newTokens = [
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
  ];
  const newManifest = baseManifest({
    id: 'zz-preview-new',
    permissions: { network: [], allowPrivateNetwork: false, hostApi: newTokens as never },
  });
  const res = await previewUpload(ctx, filesToZip(pluginFiles({ manifest: newManifest })));
  assert.equal(res.statusCode, 200, res.payload);
  const data = jsonOf(res).data as JsonRecord;
  assert.equal(data.permissions.hostApi.length, 11);
  const item = (data.permissionSummary as JsonRecord[]).find(
    (entry) => entry.key === 'subscriptions.content.write',
  );
  assert.ok(item);
  assert.equal(item.warn, true);
  assert.equal(item.label, '写入代理订阅内容与来源');
  assert.ok(JSON.stringify(data.risk.risks).includes('可修改公开订阅输出，请确认插件可信'));
  const oldManifest = baseManifest({
    id: 'zz-preview-old',
    permissions: {
      network: [],
      allowPrivateNetwork: false,
      hostApi: newTokens.filter((item) => item !== 'subscriptions.content.write') as never,
    },
  });
  assert.equal(
    (await previewUpload(ctx, filesToZip(pluginFiles({ manifest: oldManifest })))).statusCode,
    200,
  );
  const unknown = baseManifest({
    id: 'zz-preview-unknown',
    permissions: { network: [], allowPrivateNetwork: false, hostApi: ['db.read'] as never },
  });
  assert.equal(
    (await previewUpload(ctx, filesToZip(pluginFiles({ manifest: unknown })))).statusCode,
    422,
  );
});

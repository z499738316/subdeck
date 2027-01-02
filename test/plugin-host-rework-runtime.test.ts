import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn as realSpawn } from 'node:child_process';
import test from 'node:test';
import { createBackup } from '../src/platform/backup.js';
import { categorizeBackupError } from '../src/modules/backup/pipeline.js';
import { initDb } from '../src/platform/db.js';
import { generateSecretKey } from '../src/platform/crypto.js';
import { PlatformError } from '../src/platform/errors.js';
import { placePluginDirsSafe, rollbackPluginDirs } from '../src/platform/restore-plugins.js';
import { createPluginHostAuditLogger } from '../src/modules/plugin-host/audit.js';
import { createPluginHostService } from '../src/modules/plugin-host/service.js';
import { copyTreeNoSymlink, treeStats } from '../src/modules/plugin-host/archive.js';
import { createSnapshot } from '../src/modules/plugin-host/snapshots.js';
import {
  PluginBackupLimitError,
  copyPluginDirsForBackup,
  hashBackupPluginFiles,
} from '../src/modules/backup/plugin-entries.js';
import { tarHeaderFor } from '../src/modules/backup/tar.js';
import {
  baseManifest,
  createPluginHostContext,
  filesToZip,
  installUpload,
  makeClock,
  pluginFiles,
  uploadUpgrade,
} from './helpers/plugin-host-fixtures.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 测试读取宽松 JSON 响应
type JsonRecord = Record<string, any>;

const NPM_REGISTRY = 'http://127.0.0.1:4873/';
const GOOD_RESOLVED = `${NPM_REGISTRY}left-pad/-/left-pad-1.0.0.tgz`;

function dataOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { data: JsonRecord }).data;
}

function errorOf(res: { payload: string }) {
  return (JSON.parse(res.payload) as { error: JsonRecord }).error;
}

function tempDir(t: { after(fn: () => unknown): unknown }, prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function insertFakePlugin(
  db: Awaited<ReturnType<typeof createPluginHostContext>>['db'],
  id: string,
  overrides: Record<string, unknown> = {},
): void {
  const manifest = baseManifest({ id });
  db.prepare(
    `INSERT INTO host_plugins (
      id, name, version, type, description, enabled, auto_update, auto_restart, config_reload,
      data_version, manifest_json, source_kind, source_path, source_ref, installed_at, updated_at,
      last_status, revision
    ) VALUES (?, ?, ?, ?, ?, 0, 0, 0, 'restart', 1, ?, 'upload', '', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'stopped', 1)`,
  ).run(
    id,
    String(overrides.name || manifest.name),
    String(overrides.version || '1.0.0'),
    'utility',
    '',
    String(overrides.manifest_json || JSON.stringify(manifest)),
  );
}

interface BackupFixture {
  ctx: Awaited<ReturnType<typeof createPluginHostContext>>;
  id: string;
  outside: string;
  bundleDir: string;
  big: Buffer;
}

async function setupBackupFixture(t: {
  after(fn: () => unknown): unknown;
}): Promise<BackupFixture> {
  const ctx = await createPluginHostContext(t);
  const id = 'zz-bak-links';
  const versionDir = path.join(ctx.dataDir, 'plugins', id, 'versions', '1.0.0');
  const binDir = path.join(versionDir, 'node_modules', '.bin');
  const toolDir = path.join(versionDir, 'node_modules', 'tool');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(toolDir, { recursive: true });
  fs.writeFileSync(path.join(versionDir, 'plugin.json'), '{"id":"zz-bak-links"}');
  fs.writeFileSync(path.join(toolDir, 'cli.js'), 'cli');
  fs.symlinkSync('../tool/cli.js', path.join(binDir, 'tool'));
  const outside = tempDir(t, 'subdeck-bak-outside-');
  fs.writeFileSync(path.join(outside, 'secret'), 'OUTSIDE-NOT-BACKED');
  const dataRoot = path.join(ctx.dataDir, 'plugins-data', id);
  fs.mkdirSync(path.join(dataRoot, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(dataRoot, 'data.txt'), 'DATA-OK');
  fs.writeFileSync(path.join(dataRoot, 'logs', 'plugin.log'), 'LOG-SKIP');
  fs.symlinkSync(path.join(outside, 'secret'), path.join(dataRoot, 'leak'));
  const big = Buffer.alloc(1024 * 1024, 0x5a);
  fs.writeFileSync(path.join(dataRoot, 'large.bin'), big);
  const bundleDir = path.join(tempDir(t, 'subdeck-bak-bundle-'), 'bundle');
  fs.mkdirSync(bundleDir, { mode: 0o700 });
  return { ctx, id, outside, bundleDir, big };
}

function assertBackupEntries(
  copied: ReturnType<typeof copyPluginDirsForBackup>,
  id: string,
  big: Buffer,
): void {
  assert.equal(copied.present, true);
  const names = copied.entries.map((item) => item.name);
  assert.ok(names.includes(`plugins/${id}/versions/1.0.0/plugin.json`));
  assert.ok(names.includes(`plugins/${id}/versions/1.0.0/node_modules/tool/cli.js`));
  assert.ok(names.includes(`plugins-data/${id}/data.txt`));
  assert.ok(names.includes(`plugins-data/${id}/large.bin`));
  assert.equal(
    names.some((name) => name.includes('/node_modules/.bin/')),
    false,
  );
  assert.equal(
    names.some((name) => name.includes('/logs/')),
    false,
  );
  assert.equal(
    names.some((name) => name.includes('leak')),
    false,
  );
  assert.equal(copied.entries.find((item) => item.name.endsWith('large.bin'))?.size, big.length);
}

test('F2/S-08 备份跳过符号链接（含 npm .bin 相对链接）并流式复制哈希', async (t) => {
  const { ctx, id, outside, bundleDir, big } = await setupBackupFixture(t);
  const copied = copyPluginDirsForBackup(ctx.dataDir, bundleDir);
  assertBackupEntries(copied, id, big);
  assert.equal(fs.existsSync(path.join(bundleDir, `plugins-data/${id}/leak`)), false);
  const hashes = hashBackupPluginFiles(bundleDir);
  assert.equal(hashes.get(`plugins-data/${id}/large.bin`)?.size, big.length);
  const { createHash } = await import('node:crypto');
  assert.equal(
    hashes.get(`plugins-data/${id}/data.txt`)?.sha256,
    createHash('sha256').update('DATA-OK').digest('hex'),
  );
  const backupDir = path.join(tempDir(t, 'subdeck-bak-real-'), 'bundle');
  const summary = createBackup({ dataDir: ctx.dataDir, backupDir, appVersion: '4.24.0' });
  assert.equal(summary.integrity.integrity, 'ok');
  const manifestJson = JSON.parse(
    fs.readFileSync(path.join(backupDir, 'manifest.json'), 'utf8'),
  ) as { plugins?: { present: boolean; files: number } };
  assert.equal(manifestJson.plugins?.present, true);
  assert.ok((manifestJson.plugins?.files || 0) > 0);
  const sums = fs.readFileSync(path.join(backupDir, 'SHA256SUMS'), 'utf8');
  assert.equal(sums.includes('/node_modules/.bin/'), false);
  assert.equal(sums.includes('leak'), false);
  assert.equal(fs.existsSync(path.join(backupDir, 'plugin-snapshots')), false);
  void outside;
});

test('F2/S-08 备份与恢复插件条目限额：超限明确失败，恶意符号链接拒绝', async (t) => {
  const { ctx, id, outside, bundleDir } = await setupBackupFixture(t);
  copyPluginDirsForBackup(ctx.dataDir, bundleDir);
  assert.throws(
    () =>
      copyPluginDirsForBackup(ctx.dataDir, path.join(tempDir(t, 'subdeck-bak-lim-'), 'b'), {
        maxBytes: 16,
        maxFiles: 100,
      }),
    (err: unknown) => err instanceof PluginBackupLimitError,
  );
  assert.throws(
    () =>
      copyPluginDirsForBackup(ctx.dataDir, path.join(tempDir(t, 'subdeck-bak-lim2-'), 'b'), {
        maxBytes: 100 * 1024 * 1024,
        maxFiles: 1,
      }),
    (err: unknown) => err instanceof PluginBackupLimitError,
  );
  assert.throws(
    () => hashBackupPluginFiles(bundleDir, { maxBytes: 16, maxFiles: 100 }),
    (err: unknown) => err instanceof PluginBackupLimitError,
  );
  fs.symlinkSync(path.join(outside, 'secret'), path.join(bundleDir, `plugins-data/${id}/bad`));
  assert.throws(() => hashBackupPluginFiles(bundleDir), /符号链接/);
  fs.unlinkSync(path.join(bundleDir, `plugins-data/${id}/bad`));
});

test('Q-5 tar 路径上限：超长路径明确失败（不静默截断），普通深路径可写头', () => {
  const okName = `plugins-data/zz-bak-links/${'a'.repeat(80)}/${'b'.repeat(80)}/file.txt`;
  const header = tarHeaderFor(okName, 1, 0o600, 0, true);
  assert.equal(header.length, 512);
  const tooLong = `plugins-data/zz-bak-links/${'a'.repeat(120)}/${'b'.repeat(140)}/file.txt`;
  assert.throws(() => tarHeaderFor(tooLong, 1, 0o600, 0, true), /文件名过长/);
});

function makeSlowNpmSpawn(delayMs: number) {
  const stats = { active: 0, maxActive: 0, spawnCount: 0 };
  const spawnImpl = (cmd: string, args: string[], options: Record<string, unknown>) => {
    if (args[1] !== 'ci') return realSpawn(cmd, args, options as never);
    stats.spawnCount += 1;
    stats.active += 1;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>;
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => true;
    setTimeout(() => {
      const target = path.join(String(options.cwd), 'node_modules', 'left-pad');
      fs.mkdirSync(target, { recursive: true });
      fs.writeFileSync(path.join(target, 'index.js'), 'module.exports = 1;\n');
      stats.active -= 1;
      child.emit('close', 0);
    }, delayMs);
    return child;
  };
  return { spawnImpl, stats };
}

const CC_LOCK = {
  name: 'zz-cc',
  version: '1.0.0',
  lockfileVersion: 3,
  packages: {
    '': { dependencies: { 'left-pad': '1.0.0' } },
    'node_modules/left-pad': {
      version: '1.0.0',
      resolved: GOOD_RESOLVED,
      integrity: 'sha512-abcdefghijklmnopqrstuv',
    },
  },
};

function ccZip(id: string): Buffer {
  return filesToZip(
    pluginFiles({
      manifest: baseManifest({ id }),
      packageJson: { name: id, version: '1.0.0', dependencies: { 'left-pad': '1.0.0' } },
      lockfile: CC_LOCK,
    }),
  );
}

test('S-07 重型操作全局串行：并发安装/预览不并行执行 npm ci', async (t) => {
  const { spawnImpl, stats } = makeSlowNpmSpawn(80);
  const ctx = await createPluginHostContext(t, { npmRegistry: NPM_REGISTRY, spawnImpl });
  const [a, b] = await Promise.all([
    installUpload(ctx, ccZip('zz-cc-a'), 'a.zip'),
    installUpload(ctx, ccZip('zz-cc-b'), 'b.zip'),
  ]);
  assert.equal(a.statusCode, 201, a.payload);
  assert.equal(b.statusCode, 201, b.payload);
  assert.equal(stats.spawnCount, 2);
  assert.equal(stats.maxActive, 1, 'npm ci must be globally serialized');
});

test('S-07 50 插件上限在并发安装下原子生效', async (t) => {
  const ctx = await createPluginHostContext(t);
  for (let i = 0; i < 49; i += 1) insertFakePlugin(ctx.db, `zz-fill-${i}`);
  const zipA = filesToZip(pluginFiles({ manifest: baseManifest({ id: 'zz-cap-a' }) }));
  const zipB = filesToZip(pluginFiles({ manifest: baseManifest({ id: 'zz-cap-b' }) }));
  const [r1, r2] = await Promise.all([
    installUpload(ctx, zipA, 'a.zip'),
    installUpload(ctx, zipB, 'b.zip'),
  ]);
  assert.deepEqual(
    [r1.statusCode, r2.statusCode].sort((x, y) => x - y),
    [201, 422],
  );
  const failed = r1.statusCode === 422 ? r1 : r2;
  assert.equal(errorOf(failed).code, 'invalid_package');
  const count = ctx.db.prepare('SELECT COUNT(*) AS n FROM host_plugins').get() as { n: number };
  assert.equal(Number(count.n), 50);
  const failedId = r1.statusCode === 422 ? 'zz-cap-a' : 'zz-cap-b';
  assert.equal(fs.existsSync(path.join(ctx.dataDir, 'plugins', failedId)), false);
});

test('Q-3 畸形 L2 元数据启动容错：坏行隔离置异常，宿主仍可启动与列出', async (t) => {
  const dataDir = tempDir(t, 'subdeck-bad-meta-');
  generateSecretKey(path.join(dataDir, 'secret.key'));
  const { db } = initDb({ dataDir });
  t.after(() => db.close());
  db.prepare(
    `INSERT INTO host_plugins (id, name, version, type, description, enabled, manifest_json, source_kind,
      source_path, source_ref, installed_at, updated_at, last_status, revision)
     VALUES ('zz-bad-json', '坏 JSON', '1.0.0', 'utility', '', 1, '{not-json', 'upload', '', '',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'running', 1)`,
  ).run();
  db.prepare(
    `INSERT INTO host_plugins (id, name, version, type, description, enabled, manifest_json, source_kind,
      source_path, source_ref, installed_at, updated_at, last_status, revision)
     VALUES ('Bad_Id!', '坏 ID', '1.0.0', 'utility', '', 1, ?, 'upload', '', '',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'running', 1)`,
  ).run(JSON.stringify(baseManifest({ id: 'zz-fake' })));
  db.prepare(
    `INSERT INTO host_plugins (id, name, version, type, description, enabled, manifest_json, source_kind,
      source_path, source_ref, installed_at, updated_at, last_status, revision)
     VALUES ('zz-bad-ver', '坏版本', 'bogus', 'utility', '', 1, ?, 'upload', '', '',
      '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'running', 1)`,
  ).run(JSON.stringify(baseManifest({ id: 'zz-bad-ver' })));
  const clock = makeClock();
  const service = createPluginHostService({
    db,
    dataDir,
    appVersion: '4.24.0',
    clock: clock.now,
    auditWriter: null,
    autoUpdateIntervalMs: 0,
    notify: null,
  });
  try {
    await service.whenRecovered();
    const list = service.list();
    assert.equal(
      list.items.some((item) => item.id === 'Bad_Id!'),
      false,
    );
    const badJson = list.items.find((item) => item.id === 'zz-bad-json');
    assert.ok(badJson);
    assert.equal(badJson.status, 'error');
    const detail = service.get('zz-bad-json');
    assert.equal(detail.status, 'error');
    assert.equal(detail.lastError?.category, 'version_missing');
  } finally {
    await service.dispose();
  }
});

const BYTES_ENTRY = `
import fs from 'node:fs'; import path from 'node:path';
export async function activate(host) {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'data.bin'), Buffer.alloc(1024, 1));
  await host.log.write({ level: 'info', message: 'bytes-log-line' });
}
export async function deactivate() {}
`;

test('G3 详情占用数值：dataBytes/logBytes 来自真实目录', async (t) => {
  const ctx = await createPluginHostContext(t);
  const id = 'zz-bytes';
  const manifest = baseManifest({ id, permissions: { network: [], hostApi: ['log.write'] } });
  const installed = await installUpload(
    ctx,
    filesToZip(pluginFiles({ manifest, entry: BYTES_ENTRY })),
  );
  assert.equal(installed.statusCode, 201, installed.payload);
  await ctx.waitFor(async () => {
    const detail = dataOf(await ctx.request('GET', `/api/v1/extensions/plugins/${id}`));
    return detail.dataBytes >= 1024 && detail.logBytes > 0;
  });
  const detail = dataOf(await ctx.request('GET', `/api/v1/extensions/plugins/${id}`));
  assert.ok(detail.dataBytes >= 1024);
  assert.ok(detail.logBytes > 0);
});

test('G3 恢复失败原子回滚：第二根失败时回滚已放置目录', async (t) => {
  const backupDir = path.join(tempDir(t, 'subdeck-restore-atomic-src-'), 'bundle');
  fs.mkdirSync(path.join(backupDir, 'plugins', 'zz-r', 'versions', '1.0.0'), { recursive: true });
  fs.writeFileSync(path.join(backupDir, 'plugins', 'zz-r', 'versions', '1.0.0', 'index.mjs'), 'x');
  fs.mkdirSync(path.join(backupDir, 'plugins-data', 'zz-r'), { recursive: true });
  fs.writeFileSync(path.join(backupDir, 'plugins-data', 'zz-r', 'data.txt'), 'ok');
  const target = path.join(tempDir(t, 'subdeck-restore-atomic-dst-'), 'data');
  fs.mkdirSync(target, { mode: 0o700 });
  fs.symlinkSync('/etc/passwd', path.join(target, 'plugins-data'));
  let record: ReturnType<typeof placePluginDirsSafe> | null = null;
  assert.throws(
    () => {
      record = placePluginDirsSafe(backupDir, target, 'stamp');
    },
    (err: unknown) => err instanceof PlatformError,
  );
  if (record) rollbackPluginDirs(record);
  assert.equal(fs.existsSync(path.join(target, 'plugins')), false);
  assert.equal(fs.lstatSync(path.join(target, 'plugins-data')).isSymbolicLink(), true);
  assert.equal(fs.existsSync(path.join(target, '.plugins.restore-stamp')), false);
});

test('插件回滚结果可感知失败：缺少原目录副本时返回 ok=false 与保留项', (t) => {
  const target = path.join(tempDir(t, 'subdeck-restore-plug-'), 'data');
  fs.mkdirSync(path.join(target, 'plugins'), { recursive: true, mode: 0o700 });
  const record = {
    placed: true,
    targetDir: target,
    roots: [
      {
        name: 'plugins',
        staged: path.join(target, '.plugins.restore-stamp'),
        rollback: path.join(target, '.rollback-stamp-plugins'),
        hadOriginal: true,
      },
    ],
  };
  const result = rollbackPluginDirs(record);
  assert.equal(result.ok, false, '原目录副本缺失必须判回滚失败');
  assert.deepEqual(result.retained, ['plugins']);
  assert.equal(fs.existsSync(path.join(target, 'plugins')), false);
});

test('S-14 复制树：符号链接文件/目录跳过，普通文件分块复制 0600', async (t) => {
  const src = path.join(tempDir(t, 'subdeck-copy-src-'), 'src');
  const dst = path.join(tempDir(t, 'subdeck-copy-dst-'), 'dst');
  fs.mkdirSync(path.join(src, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(src, 'a.txt'), 'A');
  fs.writeFileSync(path.join(src, 'sub', 'b.txt'), 'B');
  fs.symlinkSync(path.join(src, 'a.txt'), path.join(src, 'link-a'));
  fs.symlinkSync(path.join(src, 'sub'), path.join(src, 'link-dir'));
  const stats = copyTreeNoSymlink(src, dst);
  assert.equal(stats.files, 2);
  assert.equal(fs.readFileSync(path.join(dst, 'sub', 'b.txt'), 'utf8'), 'B');
  assert.equal(fs.existsSync(path.join(dst, 'link-a')), false);
  assert.equal(fs.existsSync(path.join(dst, 'link-dir')), false);
  assert.equal(fs.statSync(path.join(dst, 'a.txt')).mode & 0o777, 0o600);
  assert.equal(treeStats(dst).files, 2);
});

test('G4 回滚启动失败切回原版本并恢复当前数据（dataVersion 一致）', async (t) => {
  const ctx = await createPluginHostContext(t);
  const id = 'zz-rb-fail';
  const v1Entry = `
import fs from 'node:fs'; import path from 'node:path';
export async function activate() {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'data.txt'), 'V1-DATA');
}
export async function deactivate() {}
`;
  const v2Entry = `
import fs from 'node:fs'; import path from 'node:path';
export async function migrate() {
  fs.writeFileSync(path.join(process.env.PLUGIN_DATA_DIR, 'data.txt'), 'V2-DATA');
}
export async function activate() {}
export async function deactivate() {}
`;
  const v1Manifest = baseManifest({ id, version: '1.0.0', dataVersion: 1 });
  const v1Zip = filesToZip(pluginFiles({ manifest: v1Manifest, entry: v1Entry }));
  const installed = await installUpload(ctx, v1Zip);
  assert.equal(installed.statusCode, 201, installed.payload);
  const dataFile = path.join(ctx.dataDir, 'plugins-data', id, 'data.txt');
  await ctx.waitFor(() => fs.existsSync(dataFile));
  assert.equal(fs.readFileSync(dataFile, 'utf8'), 'V1-DATA');

  const v2Manifest = baseManifest({ id, version: '2.0.0', dataVersion: 2 });
  const v2Zip = filesToZip(pluginFiles({ manifest: v2Manifest, entry: v2Entry }));
  const upgraded = await uploadUpgrade(ctx, id, v2Zip, 'v2.zip', {
    acknowledgeRisk: 'true',
    preUpgradeBackup: 'true',
  });
  assert.equal(upgraded.statusCode, 200, upgraded.payload);
  assert.equal(fs.readFileSync(dataFile, 'utf8'), 'V2-DATA');

  // 破坏 v1 入口，使回滚启动失败
  const v1Dir = path.join(ctx.dataDir, 'plugins', id, 'versions', '1.0.0');
  fs.chmodSync(v1Dir, 0o700);
  fs.chmodSync(path.join(v1Dir, 'index.mjs'), 0o600);
  fs.writeFileSync(
    path.join(v1Dir, 'index.mjs'),
    `export async function activate() { throw new Error('v1 broken'); }\nexport async function deactivate() {}\n`,
  );
  const rollback = await ctx.request('POST', `/api/v1/extensions/plugins/${id}/rollback`, {
    body: { acknowledgeDataLoss: true },
  });
  assert.ok(rollback.statusCode >= 400, rollback.payload);
  const err = errorOf(rollback);
  assert.equal(err.details?.rolledBack, true);
  assert.equal(err.details?.previousVersion, '2.0.0');
  const detail = dataOf(await ctx.request('GET', `/api/v1/extensions/plugins/${id}`));
  assert.equal(detail.version, '2.0.0');
  assert.equal(detail.dataVersion, 2);
  assert.equal(detail.status, 'error');
  assert.equal(fs.readFileSync(dataFile, 'utf8'), 'V2-DATA');
  const failedAudit = ctx.audit('plugin_host.rollback').at(-1) as JsonRecord;
  assert.equal(failedAudit.detail.result, 'failed');
  assert.equal(failedAudit.detail.rolledBack, true);
});

test('G4 log.write 写 api_write 审计；审计失败记宿主告警且不影响业务', async (t) => {
  const ctx = await createPluginHostContext(t);
  const entry = `
export async function activate(host) {
  await host.log.write({ level: 'info', message: 'audit log line SECRET-BODY' });
}
export async function deactivate() {}
`;
  const manifest = baseManifest({
    id: 'zz-log-audit',
    permissions: { network: [], hostApi: ['log.write'] },
  });
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry })));
  assert.equal(res.statusCode, 201, res.payload);
  await ctx.waitFor(() => ctx.audit('plugin_host.api_write').length > 0);
  const row = ctx.audit('plugin_host.api_write')[0] as JsonRecord;
  assert.equal(row.detail.capability, 'log.write');
  assert.equal(row.detail.targetType, 'log');
  assert.equal(row.detail.result, 'ok');
  assert.equal(JSON.stringify(row.detail).includes('SECRET-BODY'), false);

  const warnings: Array<{ message: string; context?: Record<string, unknown> }> = [];
  const logger = createPluginHostAuditLogger({
    auditWriter: {
      write: () => {
        throw new Error('disk full /data/secret');
      },
    },
    logger: {
      child: () => ({
        warn: (message: string, context?: Record<string, unknown>) => {
          warnings.push({ message, context });
        },
      }),
    },
  });
  assert.doesNotThrow(() =>
    logger.write('plugin_host.start', 'zz-audit', { pluginId: 'zz-audit', version: '1.0.0' }),
  );
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].message, /审计写入失败/);
  assert.equal(JSON.stringify(warnings[0].context).includes('/data/secret'), false);
});

test('S-12 集成：插件同步输出洪泛时宿主管理 API 仍可快速响应', async (t) => {
  const ctx = await createPluginHostContext(t);
  const entry = `
export async function activate() {
  const line = 'x'.repeat(100) + '\\n';
  for (let i = 0; i < 5000; i += 1) process.stdout.write(line);
}
export async function deactivate() {}
`;
  const manifest = baseManifest({ id: 'zz-flood-int' });
  const res = await installUpload(ctx, filesToZip(pluginFiles({ manifest, entry })));
  assert.equal(res.statusCode, 201, res.payload);
  const started = Date.now();
  const list = await ctx.request('GET', '/api/v1/extensions/plugins');
  assert.equal(list.statusCode, 200);
  assert.ok(Date.now() - started < 1500, 'management API must stay responsive during log flood');
  const stop = await ctx.request('POST', '/api/v1/extensions/plugins/zz-flood-int/actions/stop');
  assert.equal(stop.statusCode, 200, stop.payload);
  const logBytes = treeStats(path.join(ctx.dataDir, 'plugins-data', 'zz-flood-int', 'logs')).bytes;
  assert.ok(logBytes <= 20 * 1024 * 1024);
});

test('N-04 插件备份超限映射明确安全类别，不折叠为符号链接', async (t) => {
  const { ctx } = await setupBackupFixture(t);
  const backupDir = path.join(tempDir(t, 'subdeck-bak-limit-'), 'bundle');
  assert.throws(
    () =>
      createBackup({
        dataDir: ctx.dataDir,
        backupDir,
        appVersion: '4.24.0',
        pluginBackupLimits: { maxBytes: 16, maxFiles: 1000 },
      }),
    (err: unknown) =>
      err instanceof PlatformError &&
      (err as PlatformError).code === 'BACKUP_SOURCE_LIMIT_EXCEEDED' &&
      !String((err as Error).message).includes('符号链接'),
  );
  assert.deepEqual(categorizeBackupError({ code: 'BACKUP_SOURCE_LIMIT_EXCEEDED' }), {
    stage: 'local',
    category: 'limit',
  });
  assert.equal(fs.existsSync(backupDir), false);
});

test('N-04 备份/快照目录遍历对真实符号链接文件与目录记安全告警', async (t) => {
  const { ctx, id, bundleDir } = await setupBackupFixture(t);
  const dataRoot = path.join(ctx.dataDir, 'plugins-data', id);
  const realDir = path.join(dataRoot, 'real-dir');
  fs.mkdirSync(realDir, { recursive: true });
  fs.writeFileSync(path.join(realDir, 'inside.txt'), 'REAL-DIR-CONTENT');
  fs.symlinkSync(realDir, path.join(dataRoot, 'link-dir'));
  fs.symlinkSync(path.join(dataRoot, 'data.txt'), path.join(dataRoot, 'link-file'));
  const warnings: string[] = [];
  const copied = copyPluginDirsForBackup(ctx.dataDir, bundleDir, undefined, (message) =>
    warnings.push(message),
  );
  assert.ok(
    warnings.includes('备份目录遍历遇到符号链接目录，已跳过'),
    `backup warnings=${JSON.stringify(warnings)}`,
  );
  assert.ok(
    warnings.includes('备份目录遍历遇到符号链接文件，已跳过'),
    `backup warnings=${JSON.stringify(warnings)}`,
  );
  assert.equal(
    copied.entries.some(
      (item) => item.name.includes('link-dir') || item.name.includes('link-file'),
    ),
    false,
  );
  assert.equal(fs.existsSync(path.join(bundleDir, `plugins-data/${id}/link-dir`)), false);
  assert.equal(fs.existsSync(path.join(bundleDir, `plugins-data/${id}/link-file`)), false);
  const snapWarnings: string[] = [];
  createSnapshot(
    ctx.dataDir,
    id,
    '1.0.0',
    () => 1_700_000_000_000,
    (message) => snapWarnings.push(message),
  );
  assert.ok(
    snapWarnings.includes('快照/复制目录遍历遇到符号链接目录，已跳过'),
    `snapshot warnings=${JSON.stringify(snapWarnings)}`,
  );
  assert.ok(
    snapWarnings.includes('快照/复制目录遍历遇到符号链接文件，已跳过'),
    `snapshot warnings=${JSON.stringify(snapWarnings)}`,
  );
});
